// An in-memory WebUSB double for EXIT_XIP and flash READ.
export class MockUsb extends EventTarget {
  constructor(device) {
    super()
    this.device = device
  }
  disconnect() {
    this.device.opened = false
    const event = new Event('disconnect')
    Object.defineProperty(event, 'device', { value: this.device })
    this.dispatchEvent(event)
  }
}

export class MockUsbDevice {
  vendorId = 0x2e8a
  opened = false
  configuration = null
  commands = []
  interfaceNumber = 1
  fault
  #bytes
  #command
  #phase = 'command'

  constructor(bytes, { chip = 'RP2040', picobootOnly = false } = {}) {
    this.productId = chip === 'RP2040' ? 3 : 15
    this.interfaceNumber = picobootOnly ? 0 : 1
    this.#bytes = bytes.slice()
  }
  async open() {
    this.#phase = 'command'
    this.opened = true
  }
  async close() { this.opened = false }
  async selectConfiguration() {
    const interfaces = []
    if (this.interfaceNumber === 1) {
      interfaces.push({ interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceClass: 8, endpoints: [] }] })
    }
    interfaces.push({
      interfaceNumber: this.interfaceNumber,
      alternates: [{
        alternateSetting: 0, interfaceClass: 255, interfaceSubclass: 0, interfaceProtocol: 0,
        endpoints: [
          { endpointNumber: 4, direction: 'out', type: 'bulk', packetSize: 64 },
          { endpointNumber: 5, direction: 'in', type: 'bulk', packetSize: 64 },
        ],
      }],
    })
    this.configuration = { interfaces }
  }
  async claimInterface(number) {
    if (number !== this.interfaceNumber || this.fault === 'claim') throw new Error('interface claim failed')
    this.claimed = number
  }
  async transferOut(endpoint, data) {
    if (!this.opened || endpoint !== 4) throw new Error('Mock OUT endpoint unavailable')
    if (this.#phase === 'ack' && data.length === 1 && data[0] === 0) {
      this.#phase = 'status'
      return { status: 'ok', bytesWritten: 1 }
    }
    if (this.#phase !== 'command' || data.byteLength !== 32 ||
        data.getUint32(0, true) !== 0x431fd10b ||
        data.getUint16(10, true) !== 0 || data.getBigUint64(24, true) !== 0n) {
      throw new Error('Unexpected PICOBOOT packet')
    }
    const opcode = data.getUint8(8)
    const token = data.getUint32(4, true)
    if (opcode === 0x06 && data.getUint8(9) === 0 && data.getUint32(12, true) === 0 &&
        data.getBigUint64(16, true) === 0n) {
      this.#command = { opcode, token }
      this.#phase = 'setup-ack'
      return { status: 'ok', bytesWritten: 32 }
    }
    if (opcode !== 0x84 || data.getUint8(9) !== 8) throw new Error('Unexpected opcode')
    const offset = data.getUint32(16, true) - 0x10000000
    const length = data.getUint32(20, true)
    if (data.getUint32(12, true) !== length || offset < 0 || offset % 256 || length % 256 ||
        offset + length > this.#bytes.length) {
      throw new Error('Command outside mock flash')
    }
    this.#command = { opcode, offset, length, token }
    this.commands.push({ ...this.#command })
    this.#phase = 'data'
    return { status: 'ok', bytesWritten: this.fault === 'short-out' ? 31 : 32 }
  }
  async transferIn(endpoint, length) {
    if (this.opened && this.#phase === 'setup-ack' && endpoint === 5 && length === 64) {
      this.#phase = 'status'
      return { status: 'ok', data: new DataView(new ArrayBuffer(0)) }
    }
    if (this.fault === 'timeout') return new Promise(() => {})
    if (!this.opened || this.#phase !== 'data' || endpoint !== 5 ||
        length !== Math.ceil(this.#command.length / 64) * 64) {
      throw new Error('Unexpected PICOBOOT IN request')
    }
    if (this.fault === 'stall') return { status: 'stall' }
    this.#phase = 'ack'
    const { offset, length: requested } = this.#command
    const count = this.fault === 'short-in' ? requested - 1 : requested
    return { status: 'ok', data: new DataView(this.#bytes.slice(offset, offset + count).buffer) }
  }
  async controlTransferIn(setup, length) {
    if (!this.opened || this.#phase !== 'status' || setup.request !== 0x42 ||
        setup.index !== this.interfaceNumber || setup.recipient !== 'interface' ||
        setup.requestType !== 'vendor' || setup.value !== 0 || length !== 16) {
      throw new Error('Unexpected PICOBOOT status request')
    }
    const data = new DataView(new ArrayBuffer(16))
    const isRead = this.#command.opcode === 0x84
    data.setUint32(0, this.#command.token + (isRead && this.fault === 'token' ? 1 : 0), true)
    data.setUint32(4, isRead && this.fault === 'denied' ? 10 : 0, true)
    data.setUint8(8, this.#command.opcode)
    this.#phase = 'command'
    return { status: 'ok', data }
  }
}
