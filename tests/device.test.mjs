import assert from 'node:assert/strict'
import test from 'node:test'
import { flashBackup, sha256, simulateWrite, validatePartition, VirtualNorBackend, workingCopy } from '../web/device.mjs'
import { MockUsb, MockUsbDevice } from '../web/mock-usb.mjs'
import { choosePico, permittedPicos, PicoPicobootBackend } from '../web/picoboot.mjs'
import { referenceBoards, simulationProfile } from '../web/profiles.mjs'

test('chooser filters and previously permitted devices', async () => {
  const device = { vendorId: 0x2e8a, productId: 15 }
  Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(navigator, 'usb', { value: {
    getDevices: async () => [device, { vendorId: 1, productId: 15 }],
    requestDevice({ filters }) {
      assert.deepEqual(filters.map(f => f.productId), [3, 15])
      return Promise.resolve(device)
    },
  }, configurable: true })
  try {
    assert.equal(await choosePico(), device)
    assert.deepEqual(await permittedPicos(), [device])
    delete globalThis.isSecureContext
    assert.throws(choosePico, /HTTPS/)
  } finally {
    delete globalThis.isSecureContext
    delete navigator.usb
  }
})

function fixture(chip = 'RP2040') {
  const profile = referenceBoards[chip === 'RP2350' ? 1 : 0]
  const bytes = new Uint8Array(profile.capacity).fill(213)
  bytes[bytes.length - 1] = 12
  const device = new MockUsbDevice(bytes, { chip, picobootOnly: chip === 'RP2350' })
  const usb = new MockUsb(device)
  const open = () => PicoPicobootBackend.open(device, profile.id, { usb, timeout: 30 })
  return { profile, bytes, device, usb, open }
}

for (const chip of ['RP2040', 'RP2350']) {
  test(chip + ' claim, bounded READ and full backup', async () => {
    const { bytes, device, open } = fixture(chip)
    const backend = await open()
    assert.equal(backend.chip, chip)
    assert.equal(device.claimed, chip === 'RP2040' ? 1 : 0)
    assert.deepEqual(await backend.read(11, 65), bytes.slice(11, 76))
    await assert.rejects(backend.read(backend.capacity - 1, 2), RangeError)
    const backup = await flashBackup(backend)
    assert.equal(backup.hash, await sha256(bytes))
    assert.deepEqual(backup.bytes, bytes)
    assert.equal(backend.eraseBlock, undefined)
    assert.equal(backend.programPage, undefined)
    await backend.close()
  })
}

for (const fault of ['claim', 'short-out', 'short-in', 'stall', 'token', 'denied', 'timeout']) {
  test(fault + ' fails closed', async () => {
    const { device, open } = fixture()
    device.fault = fault
    if (fault === 'claim') {
      await assert.rejects(open(), /claim/)
    } else {
      const backend = await open()
      await assert.rejects(backend.read(0, 4096))
      await assert.rejects(backend.read(0, 4096))
      assert.equal(device.commands.length, 1)
    }
    assert.equal(device.opened, false)
  })
}

test('abort, disconnect and explicit reconnect', async () => {
  const { device, usb, open } = fixture()
  device.fault = 'timeout'
  let backend = await open()
  const abort = new AbortController()
  const pending = backend.read(0, 4096, { signal: abort.signal })
  abort.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  backend = await open()
  const disconnected = backend.read(0, 4096)
  usb.disconnect()
  await assert.rejects(disconnected, /切断/)
  device.fault = undefined
  backend = await open()
  assert.equal((await backend.read(0, 1))[0], 213)
  await backend.close()
})

test('profile requires explicit selection, rejects protected overlap', () => {
  assert.throws(() => validatePartition(simulationProfile), /選択/)
  assert.throws(() => validatePartition({
    ...simulationProfile, partitions: [{ id: 'littlefs', offset: 0, length: 8192 }],
  }, 'littlefs'), /保護領域/)
})

async function simulation() {
  const profile = simulationProfile
  const nor = new VirtualNorBackend(new Uint8Array(profile.capacity).fill(0x21))
  const backup = await flashBackup(nor)
  const partitionId = 'littlefs'
  const edited = workingCopy(profile, partitionId, backup)
  edited[5] = 255
  edited[12400] = 0
  let remounts = 0
  return { nor, profile, partitionId, backup, edited, remount: async bytes => {
    remounts++
    assert.deepEqual(bytes, edited)
  }, remountCount: () => remounts }
}

test('differential erase, NOR direction, readback and remount', async () => {
  const options = await simulation()
  assert.deepEqual((await simulateWrite(options)).map(block => block.offset), [65536, 77824])
  assert.equal(options.remountCount(), 2)
  assert.equal(await sha256(options.backup.bytes), options.backup.hash)
  assert.equal((await options.nor.read(0, 1))[0], 0x21)
  assert.throws(() => options.nor.programPage(0, new Uint8Array(256).fill(255)), /0→1/)
})

for (const cut of ['erase', 'program']) {
  test('power cut after ' + cut + ' requires recovery before retry', async () => {
    const options = await simulation()
    await assert.rejects(simulateWrite({
      ...options, fault(stage) { if (stage === cut) throw new Error('power loss') },
    }), /power loss/)
    assert.equal(options.remountCount(), 1)
    assert.equal(await sha256(options.backup.bytes), options.backup.hash)
    await assert.rejects(simulateWrite(options), /一致しません/)
    await simulateWrite({ ...options, nor: new VirtualNorBackend(options.backup.bytes) })
  })
}

test('readback mismatch and invalid filesystem prevent success', async () => {
  const options = await simulation()
  const program = options.nor.programPage.bind(options.nor)
  options.nor.programPage = (address, bytes) => {
    if (address === 65536) {
      bytes = bytes.slice()
      bytes[0] = 0
    }
    program(address, bytes)
  }
  await assert.rejects(simulateWrite(options), /Readback Verify/)
  const another = await simulation()
  await assert.rejects(simulateWrite({ ...another, remount: async () => { throw Error('corrupt LittleFS') } }), /corrupt LittleFS/)
  assert.equal(await sha256(await another.nor.read(0, another.nor.capacity)), another.backup.hash)
})
