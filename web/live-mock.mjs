import { MockDevice } from './lduf-mock.mjs'
import { LiveBackend } from './live-backend.mjs'

export function demoDevice() {
  const device = new MockDevice()
  const utf8 = new TextEncoder()
  device.files.set('/data/readme.txt', utf8.encode('LittleFS Studio · LDUF v1\n'.repeat(42)))
  device.files.set('/data/notes.txt', utf8.encode('Mock CDC file service\n'))
  return device
}

export function connectMock(device, mode) {
  device.grant(mode)
  return LiveBackend.connect(device.open(), { mock: true })
}
