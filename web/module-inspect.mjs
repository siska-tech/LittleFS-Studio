import { crc32 } from './file-inspect.mjs'

// Header layouts from LittleDOʳS 0a1f8c1, runtime LoadPlan and xip::Plan.
export function describeModule(bytes) {
  const fail = message => { throw new Error(message) }
  const magic = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  const type = magic(0)
  const compressed = type === 'LZDM'
  const xip = type === 'LDX1' || type === 'LDH1'
  const offset = compressed ? 12 : 0
  if (bytes.length < offset + 64 || (!xip && magic(offset) !== 'LDM1')) fail('対応する LittleDOʳS モジュールヘッダーがありません')
  const data = new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.length - offset)
  const field = index => data.getUint32(index, true)
  const version = data.getUint16(4, true)
  const kind = data.getUint8(9)
  if (!(version === 1 || (xip && version === 2)) || data.getUint16(6, true) !== 64 ||
      data.getUint8(8) !== 1 || ![1, 2].includes(kind) || data.getUint8(10) !== 1) {
    fail('対応外のヘッダー、ISA、種別または ABI です')
  }
  const code = field(24), rodata = field(28), init = field(32)
  const bss = field(36), stack = field(40), ram = field(44), stored = field(56)
  const descriptorOnly = xip && bytes.length === 64
  const align4 = size => Math.ceil(size / 4) * 4
  if (xip) {
    if (stored < 64 + code + rodata || (!descriptorOnly && stored > bytes.length) || code < 2 ||
        (type === 'LDH1') !== (field(52) > 0)) fail('XIP モジュールの境界が不正です')
  } else {
    const dataEnd = 64 + align4(code) + align4(rodata) + align4(init)
    const table = field(52)
    if (!code || stored !== dataEnd + table || table % 4 || field(48) !== (table ? dataEnd : 0)) {
      fail('RAM モジュールの境界が不正です')
    }
    if (compressed) {
      const envelope = new DataView(bytes.buffer, bytes.byteOffset, 12)
      if (envelope.getUint32(4, true) !== 257 || !envelope.getUint32(8, true) ||
          bytes.length !== 76 + envelope.getUint32(8, true) + table) fail('LZDM の格納長が不正です')
    } else if (bytes.length !== stored) fail('LDM1 の格納長が不正です')
  }
  const integrity = descriptorOnly ? 'XIP 記述子 · extent の CRC 未検証' : compressed ? '展開後の CRC 未検証' :
    crc32(bytes.subarray(0, stored), 60, 64) === field(60) ? 'パッケージ CRC-32 一致' : 'パッケージ CRC-32 不一致'
  return [
    type + ' v' + version + ' · ' + (kind === 1 ? 'XAP アプリ' : 'XSV サービス') + ' · ARMv6-M Thumb · ABI 1.' + data.getUint8(11),
    (xip ? 'XIP Flash' : 'リンク基底') + ' 0x' + field(16).toString(16) + ' · entry 0x' + field(20).toString(16),
    'Code ' + code + ' B · RO ' + rodata + ' B · Data ' + init + ' B · BSS ' + bss + ' B',
    'RAM ' + ram + ' B · stack ' + stack + ' B · ' + integrity,
  ].join('\n')
}
