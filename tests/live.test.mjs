import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { chooseFilePort, LiveBackend, liveChild, openConfirmedFilePort } from '../web/live-backend.mjs'
import { connectMock, demoDevice } from '../web/live-mock.mjs'
import { MockDevice } from '../web/lduf-mock.mjs'
import { CHUNK, MAX_FILE, OP, STATUS, crc32, decode, encode, u32 } from '../web/lduf-protocol.mjs'
import { liveError } from '../web/live-errors.mjs'

const payload = new Uint8Array(2049).map((_, i) => i % 251)
const hasStatus = status => error => error?.status === status
const source = bytes => new Blob([bytes])
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function fixture(mode = 1, capacity) {
  const device = new MockDevice()
  if (capacity) device.capacity = capacity
  device.files.set('/data/source.bin', payload)
  device.grant(mode)
  return { device, wire: device.open() }
}

test('browser build decodes and reproduces all eight pinned Golden packets byte for byte', () => {
  const lines = readFileSync(new URL('../vendor/lduf/golden.hex', import.meta.url), 'utf8').trim().split(/\r?\n/)
  assert.equal(lines.length, 8)
  for (const line of lines) {
    const [name, hex] = line.split(' ')
    const bytes = Uint8Array.from(Buffer.from(hex, 'hex'))
    const frame = decode(bytes)
    assert(frame.id > 0, name)
    assert.deepEqual(encode(frame), bytes, name)
  }
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926)
})

test('picker is explicit and an unconfirmed Shell selection is left unopened', async () => {
  let touched = 0
  const port = { open() { touched++ } }
  const serial = {
    requestPort(options) {
      assert.deepEqual(options.filters, [{ usbVendorId: 0xc0de, usbProductId: 0xcaff }])
      return Promise.resolve(port)
    },
    getPorts() { assert.fail('automatic probes are forbidden') },
  }
  assert.equal(await chooseFilePort(serial), port)
  assert.throws(() => openConfirmedFilePort(port, false), /確認/)
  assert.equal(touched, 0)
  assert.match(liveError(new DOMException('', 'SecurityError'), 'chooser'), /権限/)
  assert.match(liveError(new DOMException('', 'NetworkError'), 'connect', true), /競合/)
  assert.match(liveError(new Error('USBFILE response timed out'), 'connect', true), /期限切れ/)
})

test('Mock RO reports identity, metadata, space and a verified 512 B stream', async () => {
  const device = demoDevice()
  device.files.set('/data/source.bin', payload)
  const backend = await connectMock(device, 1)
  assert.equal(backend.info.firmware, null)
  assert.equal(backend.info.version, 1)
  assert.equal(backend.info.mode, 1)
  assert.equal(backend.volumes[0].driver, 'LittleFS')
  assert.equal((await backend.space(1)).total, device.capacity)
  assert((await backend.list('/data')).find(entry => entry.path === '/data/source.bin').readOnly)
  const progress = []
  const result = await backend.download('/data/source.bin', { progress: count => progress.push(count) })
  assert.deepEqual(progress, [0, 512, 1024, 1536, 2048, 2049])
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()), payload)
  assert.equal(result.crc32, crc32(payload))
  assert.equal(result.size, payload.length)
  await assert.rejects(backend.mkdir('/data/test'), hasStatus(STATUS.READ_ONLY))
  await backend.disconnect()
  assert.equal(device.mode, 0)
  assert.throws(() => device.open(), hasStatus(STATUS.DENIED))
})

test('real policy checks identity and refuses advertised RW without a verified volume grant', async () => {
  const { wire } = fixture(2)
  const ops = []
  const backend = await LiveBackend.connect({
    close: wire.close,
    async exchange(packet) {
      const op = decode(packet).op
      ops.push(op)
      const answer = decode(await wire.exchange(packet))
      if (op === OP.GET_DEVICE_INFO) answer.payload = Uint8Array.of(2, 1)
      if (op === OP.GET_SPACE) answer.payload[0] = 1
      return encode(answer)
    },
  })
  assert.deepEqual([backend.info.name, backend.info.mcu], ['PicoCalc', 'RP2350'])
  assert.equal(backend.info.mode, 2)
  assert.equal((await backend.space(1)).free, null)
  assert(!backend.canWrite('/data', OP.BEGIN_WRITE))
  await assert.rejects(backend.upload('/data/new', source(payload)), hasStatus(STATUS.READ_ONLY))
  await assert.rejects(backend.rename('/data/source.bin', '/data/new'), hasStatus(STATUS.READ_ONLY))
  await backend.disconnect()
  assert(!ops.some(op => op >= OP.BEGIN_WRITE && op <= OP.RENAME))
})

test('Mock RW gates by volume, mode and bitmap and supports a sequential batch', async () => {
  const { device, wire } = fixture(2)
  const backend = await LiveBackend.connect({
    close: wire.close,
    async exchange(packet) {
      const answer = decode(await wire.exchange(packet))
      // Remove only REMOVE in the operations bitmap.
      if (decode(packet).op === OP.GET_CAPABILITIES) answer.payload[2] &= ~(1 << 6)
      return encode(answer)
    },
  }, { mock: true })
  assert(backend.canWrite('/data', OP.BEGIN_WRITE))
  assert(!backend.canWrite('/', OP.BEGIN_WRITE))
  assert(!backend.canWrite('/data', OP.REMOVE))
  await backend.mkdir('/data/batch')
  for (const name of ['a', 'b']) {
    await backend.upload('/data/batch/' + name, source(payload))
    assert.deepEqual(device.files.get('/data/batch/' + name), payload)
  }
  await backend.rename('/data/batch/a', '/data/batch/c')
  assert(!device.files.has('/data/batch/a'))
  assert(device.files.has('/data/batch/c'))
  await assert.rejects(backend.remove('/data/batch/c'), hasStatus(STATUS.READ_ONLY))
  await backend.disconnect()
  const again = await connectMock(device, 2)
  await again.remove('/data/batch/c')
  assert(!device.files.has('/data/batch/c'))
  await again.disconnect()
})

test('Mock upload cancellation, no space and COMMIT failure do not publish', async () => {
  const { device, wire } = fixture(2)
  const seen = []
  let commitFault = false
  const backend = await LiveBackend.connect({
    close: wire.close,
    exchange(packet) {
      const op = decode(packet).op
      seen.push(op)
      if (commitFault && op === OP.COMMIT_WRITE) device.nextFailure = STATUS.VERIFY_FAILED
      return wire.exchange(packet)
    },
  }, { mock: true })
  const cancel = new AbortController()
  await assert.rejects(backend.upload('/data/cancel', source(payload), {
    signal: cancel.signal,
    progress(done) { if (done === CHUNK) cancel.abort() },
  }), { name: 'AbortError' })
  assert(!device.files.has('/data/cancel'))
  assert(seen.includes(OP.ABORT_WRITE))
  await assert.rejects(backend.upload('/data/full', { size: device.capacity }), hasStatus(STATUS.NO_SPACE))
  commitFault = true
  await assert.rejects(backend.upload('/data/commit', source(payload)), hasStatus(STATUS.VERIFY_FAILED))
  assert(!device.files.has('/data/commit'))
  await backend.disconnect()
})

for (const [reason, expected] of [['file CRC', STATUS.VERIFY_FAILED], ['frame CRC', STATUS.CRC], ['generation', STATUS.STALE_SESSION], ['handle', STATUS.STALE_HANDLE], ['size', STATUS.VERIFY_FAILED]]) {
  test('unverified download is not returned on ' + reason, async () => {
    const { wire } = fixture()
    let seen = 0
    const backend = await LiveBackend.connect({
      close: wire.close,
      async exchange(packet) {
        const { op } = decode(packet)
        const bytes = await wire.exchange(packet)
        if (op === OP.CLOSE && reason === 'file CRC') return encode({ ...decode(bytes), payload: u32(0) })
        if (op === OP.OPEN_READ && reason === 'size') {
          const reply = decode(bytes)
          reply.payload[8]--
          return encode(reply)
        }
        if (op === OP.READ && ++seen === 2) {
          if (reason === 'frame CRC') bytes[bytes.length - 1] ^= 1
          else if (reason === 'generation') return encode({ ...decode(bytes), generation: 12345 })
          else if (reason === 'handle') return encode({ ...decode(bytes), status: STATUS.STALE_HANDLE, payload: new Uint8Array() })
        }
        return bytes
      },
    }, { mock: true })
    await assert.rejects(backend.download('/data/source.bin'), hasStatus(expected))
    if (['frame CRC', 'generation'].includes(reason)) assert(backend.closed)
    await backend.disconnect()
  })
}

test('one in-flight request, cancellation between chunks and USB loss during a request', async () => {
  const { device, wire } = fixture()
  const waiting = deferred()
  const release = deferred()
  const ops = []
  let hold = true
  const backend = await LiveBackend.connect({
    close: wire.close,
    async exchange(packet) {
      const { op } = decode(packet)
      ops.push(op)
      if (op === OP.READ && hold) {
        waiting.resolve()
        await release.promise
      }
      return wire.exchange(packet)
    },
  }, { mock: true })
  const cancel = new AbortController()
  const transfer = backend.download('/data/source.bin', { signal: cancel.signal })
  await waiting.promise
  await assert.rejects(backend.space(1), hasStatus(STATUS.BUSY))
  cancel.abort()
  assert(!ops.includes(OP.CANCEL))
  hold = false
  release.resolve()
  await assert.rejects(transfer, { name: 'AbortError' })
  assert.equal(ops.filter(op => op === OP.CANCEL).length, 1)
  assert.equal((await backend.download('/data/source.bin')).size, payload.length)
  const old = backend.download('/data/source.bin')
  await backend.close()
  await assert.rejects(old, { name: 'AbortError' })
  assert.throws(() => device.open(), hasStatus(STATUS.DENIED))
  const fresh = await connectMock(device, 1)
  assert.equal((await fresh.download('/data/source.bin')).size, payload.length)
  await fresh.disconnect()
})

test('negotiated file/path limits and unsupported chunk size fail before I/O', async () => {
  const { wire } = fixture(2)
  const ops = []
  const backend = await LiveBackend.connect({
    close: wire.close,
    async exchange(packet) {
      const { op } = decode(packet)
      ops.push(op)
      const reply = decode(await wire.exchange(packet))
      if (op === OP.GET_CAPABILITIES) reply.payload[7] = 32
      return encode(reply)
    },
  }, { mock: true })
  assert.throws(() => liveChild('/', 'あ'.repeat(85)), hasStatus(STATUS.TOO_LARGE))
  assert.throws(() => liveChild('/data', 'a/b'), hasStatus(STATUS.INVALID))
  await assert.rejects(backend.stat('/data/' + 'a'.repeat(27)), hasStatus(STATUS.TOO_LARGE))
  await assert.rejects(backend.upload('/data/test', { size: MAX_FILE + 1 }), hasStatus(STATUS.TOO_LARGE))
  assert(!ops.includes(OP.STAT) && !ops.includes(OP.BEGIN_WRITE))
  await backend.disconnect()
  const another = fixture()
  await assert.rejects(LiveBackend.connect({
    close: another.wire.close,
    async exchange(packet) {
      const reply = decode(await another.wire.exchange(packet))
      if (decode(packet).op === OP.GET_CAPABILITIES) reply.payload[6] = 1
      return encode(reply)
    },
  }, { mock: true }), hasStatus(STATUS.UNSUPPORTED))
})

test('timeout after a manually confirmed wrong port sends just one HELLO and lowers DTR', async () => {
  let closed = 0
  const packets = []
  const dtr = []
  const shell = {
    async open() {},
    readable: new ReadableStream(),
    writable: new WritableStream({ write: packet => packets.push(packet) }),
    async setSignals(signals) { dtr.push(signals.dataTerminalReady) },
    async close() { closed++ },
  }
  const wire = await openConfirmedFilePort(shell, true)
  await assert.rejects(LiveBackend.connect(wire, { timeout: 15 }), /timed out/)
  await wire.close()
  assert.deepEqual(dtr, [true, false])
  assert.equal(closed, 1)
  assert.equal(packets.length, 1)
  assert.equal(decode(packets[0]).op, OP.HELLO)
  assert(!packets[0].includes(10) && !packets[0].includes(13))
})
