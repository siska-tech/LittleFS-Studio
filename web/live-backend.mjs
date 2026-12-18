import { Client } from './lduf-client.mjs'
import { CHUNK, MAX_FILE, MAX_PATH, OP, STATUS, VERSION, ProtocolError, decode, pathBytes } from './lduf-protocol.mjs'
import { openFilePort } from './lduf-web-serial.mjs'

const boardInfo = new Map([
  [1, ['PicoCalc', 'RP2040']], [2, ['PicoCalc', 'RP2350']],
  [3, ['KAGURA-HD Host', 'RP2040']], [4, ['KAGURA-HD Host', 'RP2350']],
])
const readOps = [OP.STAT, OP.OPEN_READ, OP.READ, OP.CLOSE, OP.CANCEL]
const sendOps = [OP.BEGIN_WRITE, OP.WRITE_CHUNK, OP.COMMIT_WRITE, OP.ABORT_WRITE]
const drivers = new Map([[1, 'LittleFS'], [2, 'FATFS'], [4, 'RAMFS']])
const unavailableSpace = { total: null, free: null }

export function chooseFilePort(serial = globalThis.navigator?.serial) {
  if (!serial) throw new Error('Web Serial を使用できません。Chrome／Edge の HTTPS または localhost を使用してください')
  return serial.requestPort({ filters: [{ usbVendorId: 0xc0de, usbProductId: 0xcaff }] })
}

export function openConfirmedFilePort(port, confirmed) {
  if (confirmed !== true) throw new Error('ファイル転送用 CDC の確認が必要です')
  return openFilePort(port)
}

export function liveChild(parent, name) {
  if (name.includes('/') || !name.length) throw new ProtocolError(STATUS.INVALID)
  const path = (parent === '/' ? '' : parent) + '/' + name
  pathBytes(path)
  return path
}

// Invalidating the lifetime releases the caller even if an OS serial promise has not settled.
async function exchangeUntilClosed(transport, packet, signal) {
  signal.throwIfAborted()
  let abort
  try {
    const closed = new Promise((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    return await Promise.race([transport.exchange(packet), closed])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export class LiveBackend {
  #client
  #wire
  #controller = new AbortController()
  #closePromise
  #busy = false
  #mock
  #info
  #volumes

  constructor(transport, { mock = false, timeout } = {}) {
    this.#wire = transport
    this.#mock = mock
    this.#client = new Client({
      exchange: packet => {
        // Defence in depth for the currently qualified physical policy.
        if (!mock) {
          const { op } = decode(packet)
          if (op >= OP.BEGIN_WRITE && op <= OP.RENAME) throw new ProtocolError(STATUS.READ_ONLY)
        }
        return exchangeUntilClosed(transport, packet, this.#controller.signal)
      },
      close: () => this.close(),
    }, timeout)
  }

  static async connect(transport, options) {
    const backend = new LiveBackend(transport, options)
    try {
      const { device, capabilities } = await backend.#client.connect()
      if (device.transport !== (backend.#mock ? 0 : 1) || ![1, 2, 3].includes(capabilities.mode) ||
          capabilities.chunk !== CHUNK || capabilities.pathLimit < 1 || capabilities.pathLimit > MAX_PATH ||
          capabilities.fileLimit > MAX_FILE) {
        throw new ProtocolError(STATUS.UNSUPPORTED)
      }
      const board = boardInfo.get(device.board)
      backend.#info = Object.freeze({
        name: backend.#mock ? 'Mock USBFILE' : board?.[0] ?? '不明',
        mcu: board?.[1] ?? '不明', firmware: null, version: VERSION, ...capabilities,
      })
      backend.#require(OP.LIST_VOLUMES)
      backend.#volumes = Object.freeze((await backend.#client.volumes()).map(volume => Object.freeze({
        ...volume, driver: drivers.get(volume.id),
        // LIST_VOLUMES is a presence mask. The only explicit RW grant in the handoff is Mock /data.
        writableRoot: backend.#mock && volume.id === 1 && capabilities.mode === 2 ? '/data' : null,
      })))
      return backend
    } catch (error) {
      void backend.close().catch(() => {})
      throw error
    }
  }

  get info() { return this.#info }
  get volumes() { return this.#volumes }
  get closed() { return this.#controller.signal.aborted }

  supports(...ops) { return ops.every(op => !!(this.#info.operations & (1 << (op - 1)))) }
  get canDownload() { return this.supports(...readOps) }

  #require(...ops) {
    if (!this.supports(...ops)) throw new ProtocolError(STATUS.UNSUPPORTED)
  }

  #volume(path) {
    if (path === '/sd' || path.startsWith('/sd/')) return this.#volumes.find(volume => volume.id === 2)
    if (path === '/ram' || path.startsWith('/ram/')) return this.#volumes.find(volume => volume.id === 4)
    return this.#volumes.find(volume => volume.id === 1)
  }

  #path(path) {
    if (pathBytes(path).length > this.#info.pathLimit) throw new ProtocolError(STATUS.TOO_LARGE)
    if (!this.#volume(path)) throw new ProtocolError(STATUS.NOT_FOUND)
    return path
  }

  canWrite(path, operation) {
    const root = this.#volume(path)?.writableRoot
    return !this.closed && this.#mock && this.#info.mode === 2 && !!root &&
      (path === root || path.startsWith(root + '/')) &&
      this.supports(...(operation === OP.BEGIN_WRITE ? sendOps : [operation]))
  }

  #writePath(path, operation) {
    this.#path(path)
    if (!this.canWrite(path, operation) || this.#volume(path).writableRoot === path) {
      throw new ProtocolError(STATUS.READ_ONLY)
    }
    return path
  }

  async #run(operation) {
    this.#controller.signal.throwIfAborted()
    if (this.#busy) throw new ProtocolError(STATUS.BUSY)
    this.#busy = true
    try {
      const result = await operation()
      this.#controller.signal.throwIfAborted()
      return result
    } finally {
      this.#busy = false
    }
  }

  list(path, signal) {
    return this.#run(async () => {
      this.#require(OP.LIST_DIR)
      signal?.throwIfAborted()
      const entries = []
      const names = new Set()
      for await (const entry of this.#client.list(this.#path(path))) {
        signal?.throwIfAborted()
        // A listed child can exceed the negotiated path limit. Render it; validate before opening it.
        if (!entry.name || entry.name.includes('/') || names.has(entry.name)) throw new ProtocolError(STATUS.INVALID)
        const child = (path === '/' ? '' : path) + '/' + entry.name
        pathBytes('/' + entry.name)
        names.add(entry.name)
        if (this.#volume(child)) entries.push({ ...entry, path: child, label: entry.name })
      }
      return entries
    })
  }

  stat(path) {
    return this.#run(() => {
      this.#require(OP.STAT)
      return this.#client.stat(this.#path(path))
    })
  }

  space(id) {
    return this.#run(() => {
      if (!this.#volumes.some(volume => volume.id === id)) throw new ProtocolError(STATUS.NOT_FOUND)
      return this.supports(OP.GET_SPACE) ? this.#client.space(id) : unavailableSpace
    })
  }

  download(path, { signal, progress } = {}) {
    return this.#run(async () => {
      this.#require(...readOps)
      signal?.throwIfAborted()
      const { size, directory } = await this.#client.stat(this.#path(path))
      if (directory) throw new ProtocolError(STATUS.INVALID)
      if (size > this.#info.fileLimit) throw new ProtocolError(STATUS.TOO_LARGE)
      const parts = []
      let batch = []
      let batchBytes = 0
      let count = 0
      const flush = () => {
        if (batchBytes) parts.push(new Blob(batch))
        batch = []
        batchBytes = 0
      }
      progress?.(0, size, 'transfer')
      const result = await this.#client.download(path, async chunk => {
        signal?.throwIfAborted()
        count += chunk.length
        if (count > size) throw new ProtocolError(STATUS.VERIFY_FAILED)
        batch.push(chunk)
        batchBytes += chunk.length
        if (batchBytes >= 64 * 1024) flush()
        progress?.(count, size, 'transfer')
      }, signal)
      signal?.throwIfAborted()
      if (count !== size || result.size !== size) throw new ProtocolError(STATUS.VERIFY_FAILED)
      flush()
      return { ...result, blob: new Blob(parts, { type: 'application/octet-stream' }) }
    })
  }

  upload(path, file, { signal, progress } = {}) {
    return this.#run(async () => {
      this.#writePath(path, OP.BEGIN_WRITE)
      if (file.size > this.#info.fileLimit) throw new ProtocolError(STATUS.TOO_LARGE)
      async function* chunks() {
        for (let offset = 0; offset < file.size; offset += CHUNK) {
          signal?.throwIfAborted()
          const end = Math.min(file.size, offset + CHUNK)
          yield new Uint8Array(await file.slice(offset, end).arrayBuffer())
          progress?.(end, file.size, 'transfer')
        }
        signal?.throwIfAborted()
        progress?.(file.size, file.size, 'commit')
      }
      progress?.(0, file.size, 'transfer')
      return this.#client.upload(path, file.size, chunks(), signal)
    })
  }

  mkdir(path) { return this.#run(() => this.#client.mkdir(this.#writePath(path, OP.MKDIR))) }
  remove(path) { return this.#run(() => this.#client.remove(this.#writePath(path, OP.REMOVE))) }
  rename(from, to) {
    return this.#run(() => this.#client.rename(this.#writePath(from, OP.RENAME), this.#writePath(to, OP.RENAME)))
  }

  async disconnect() {
    if (this.closed || this.#busy || !this.supports(OP.DISCONNECT)) return this.close()
    try {
      await this.#client.disconnect()
    } finally {
      await this.close()
    }
  }

  close() {
    if (!this.#closePromise) {
      this.#controller.abort(new DOMException('Live セッションを終了しました', 'AbortError'))
      this.#closePromise = Promise.resolve().then(() => this.#wire.close())
    }
    return this.#closePromise
  }
}
