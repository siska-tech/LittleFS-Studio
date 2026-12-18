import { PAGE_SIZE, validateRange } from './device.mjs'
import { referenceBoards } from './profiles.mjs'

const VID = 0x2e8a
const chips = new Map([[3, 'RP2040'], [15, 'RP2350']])
const XIP_BASE = 0x10000000
const READ = 0x84
const EXIT_XIP = 0x06
const CHUNK = 4096
const requireUsb = () => {
  if (!globalThis.isSecureContext || !navigator.usb) throw new Error('WebUSB には HTTPS または localhost と対応ブラウザが必要です')
  return navigator.usb
}

export async function permittedPicos() {
  return (await requireUsb().getDevices()).filter(device => identify(device))
}

export function choosePico() {
  const filters = Array.from(chips.keys(), productId => ({ vendorId: VID, productId }))
  return requireUsb().requestDevice({ filters })
}

export function identify(device) {
  return device.vendorId === VID ? chips.get(device.productId) : undefined
}

function picobootInterface(configuration) {
  const candidates = []
  for (const iface of configuration.interfaces) {
    const alt = iface.alternates.find(candidate => candidate.alternateSetting === 0)
    if (!alt || alt.interfaceClass !== 0xff || alt.interfaceSubclass !== 0 || alt.interfaceProtocol !== 0 ||
        alt.endpoints.length !== 2 || alt.endpoints.some(ep => ep.type !== 'bulk')) continue
    const input = alt.endpoints.find(ep => ep.direction === 'in')
    const output = alt.endpoints.find(ep => ep.direction === 'out')
    if (input?.packetSize > 0 && output) candidates.push({ index: iface.interfaceNumber, input, output })
  }
  if (candidates.length !== 1) throw new Error('PICOBOOT インターフェースを一意に特定できません')
  return candidates[0]
}

function deadline(operation, signal, milliseconds) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    const abort = () => {
      cleanup()
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('WebUSB 操作がタイムアウトしました'))
    }, milliseconds)
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve().then(() => {
      signal.throwIfAborted()
      return operation()
    }).then(resolve, reject).finally(cleanup)
  }).finally(() => signal.throwIfAborted())
}

function packet(token, opcode, offset, length) {
  const result = new DataView(new ArrayBuffer(32))
  result.setUint32(0, 0x431fd10b, true)
  result.setUint32(4, token, true)
  result.setUint8(8, opcode)
  if (opcode === READ) {
    result.setUint8(9, 8)
    result.setUint32(12, length, true)
    result.setUint32(16, XIP_BASE + offset, true)
    result.setUint32(20, length, true)
  }
  return result
}

function received(result, length, stage) {
  if (result.status !== 'ok' || result.data?.byteLength !== length) {
    throw new Error(`PICOBOOT ${stage} 失敗（${result.status}、${result.data?.byteLength ?? 0}/${length} bytes）`)
  }
  return result.data
}

// Physical transport exposes only buffered reads using fixed opcodes.
export class PicoPicobootBackend {
  #device
  #iface
  #usb
  #disconnect
  #lifetime = new AbortController()
  #active = false
  #prepared = false
  #token = 0
  #timeout

  constructor(device, profile, usb, timeout) {
    this.#device = device
    this.#usb = usb
    this.#timeout = timeout
    Object.defineProperties(this, {
      capacity: { value: profile.capacity, enumerable: true },
      chip: { value: profile.chip, enumerable: true },
    })
    this.#disconnect = event => {
      if (event.device === device) void this.close(new Error('PICOBOOT が切断されました'))
    }
    usb.addEventListener('disconnect', this.#disconnect)
  }

  static async open(device, profileId, { usb = requireUsb(), signal, timeout = 5000 } = {}) {
    const profile = referenceBoards.find(board => board.id === profileId && board.chip === identify(device))
    if (!profile) throw new Error('搭載モジュールと一致する Board Profile を選択してください')
    if (device.opened) throw new Error('既存のデバイス接続を閉じてください')
    const backend = new PicoPicobootBackend(device, profile, usb, timeout)
    const sessionSignal = backend.#signal(signal)
    const run = fn => deadline(fn, sessionSignal, timeout)
    try {
      await run(async () => {
        await device.open()
        // open may complete after the deadline.
        if (sessionSignal.aborted) await device.close()
      })
      if (!device.configuration) await run(() => device.selectConfiguration(1))
      backend.#iface = picobootInterface(device.configuration)
      await run(() => device.claimInterface(backend.#iface.index))
      return backend
    } catch (error) {
      void backend.close(error)
      throw error
    }
  }

  #signal(signal) {
    return signal ? AbortSignal.any([this.#lifetime.signal, signal]) : this.#lifetime.signal
  }

  get closed() { return this.#lifetime.signal }

  async #send(run, opcode, offset = 0, size = 0) {
    const token = ++this.#token >>> 0
    const { input, output, index } = this.#iface
    const sent = await run(() => this.#device.transferOut(output.endpointNumber, packet(token, opcode, offset, size)))
    if (sent.status !== 'ok' || sent.bytesWritten !== 32) throw new Error('PICOBOOT コマンド送信失敗')
    let data
    if (opcode === READ) {
      data = received(await run(() => this.#device.transferIn(input.endpointNumber, size)), size, 'READ')
      // Both picotool and picoflash request a one-byte OUT for this ROM ACK.
      const ack = await run(() => this.#device.transferOut(output.endpointNumber, Uint8Array.of(0)))
      if (ack.status !== 'ok' || ![0, 1].includes(ack.bytesWritten)) throw new Error('PICOBOOT ACK 送信失敗')
    } else {
      received(await run(() => this.#device.transferIn(input.endpointNumber, input.packetSize)), 0, 'ACK')
    }
    const setup = { requestType: 'vendor', recipient: 'interface', request: 0x42, value: 0, index }
    const status = received(await run(() => this.#device.controlTransferIn(setup, 16)), 16, 'CMD_STATUS')
    if (status.getUint32(0, true) !== token || status.getUint8(8) !== opcode ||
        status.getUint32(4, true) !== 0 || status.getUint8(9) !== 0) {
      throw new Error(`PICOBOOT の完了を確認できません（status ${status.getUint32(4, true)}）`)
    }
    return data
  }

  async read(offset, length, { signal, progress } = {}) {
    validateRange(offset, length, this.capacity)
    if (this.#active) throw new Error('別の USB 操作を実行中です')
    const sessionSignal = this.#signal(signal)
    sessionSignal.throwIfAborted()
    this.#active = true
    try {
      const bytes = new Uint8Array(length)
      const run = fn => deadline(fn, sessionSignal, this.#timeout)
      if (!this.#prepared) {
        // Set up serial flash reads. This changes volatile state only.
        await this.#send(run, EXIT_XIP)
        this.#prepared = true
      }
      const end = offset + length
      const alignedEnd = Math.ceil(end / PAGE_SIZE) * PAGE_SIZE
      for (let start = offset - offset % PAGE_SIZE; start < alignedEnd; start += CHUNK) {
        const size = Math.min(CHUNK, alignedEnd - start)
        const data = await this.#send(run, READ, start, size)
        const copyStart = Math.max(start, offset)
        const copyEnd = Math.min(start + size, end)
        const available = new Uint8Array(data.buffer, data.byteOffset + copyStart - start, copyEnd - copyStart)
        bytes.set(available, copyStart - offset)
        progress?.(copyEnd - offset, length)
      }
      sessionSignal.throwIfAborted()
      return bytes
    } catch (error) {
      // An interrupted command can leave ROM mid-transaction. Discard the session.
      void this.close(error)
      throw error
    } finally {
      this.#active = false
    }
  }

  async close(reason = new Error('USB セッションを終了しました')) {
    if (this.#lifetime.signal.aborted) return
    this.#lifetime.abort(reason)
    this.#usb.removeEventListener('disconnect', this.#disconnect)
    try {
      if (this.#device.opened) await this.#device.close()
    } catch {
      // A physically disconnected device may already have been closed by the UA.
    }
  }
}
