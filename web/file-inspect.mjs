export function crc32(bytes, zeroStart = -1, zeroEnd = -1) {
  let result = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    result ^= i >= zeroStart && i < zeroEnd ? 0 : bytes[i]
    for (let bit = 0; bit < 8; bit++) result = (result >>> 1) ^ (0xedb88320 & -(result & 1))
  }
  return (~result) >>> 0
}

export const textLimit = 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const encoder = new TextEncoder()
const invalidText = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/

export function decodeText(bytes) {
  if (bytes.length > textLimit) return null
  try {
    const raw = decoder.decode(bytes)
    if (invalidText.test(raw)) return null
    const bom = raw.startsWith('\ufeff')
    const text = bom ? raw.slice(1) : raw
    const endings = [...new Set(text.match(/\r\n|\r|\n/g))]
    return { text: text.replace(/\r\n|\r/g, '\n'), bom, endings }
  } catch {
    return null
  }
}

export function encodeText(original, text, lineEnding) {
  if (text === original.text) return null
  if (invalidText.test(text)) throw new Error('テキストに保存できない制御文字があります')
  const ending = lineEnding ?? original.endings[0] ?? '\n'
  const raw = (original.bom ? '\ufeff' : '') + text.replaceAll('\n', ending)
  const bytes = encoder.encode(raw)
  if (decoder.decode(bytes) !== raw || bytes.length > textLimit) throw new Error('UTF-8 またはテキスト編集の容量上限を確認してください')
  return bytes
}

const hex = (value, digits) => value.toString(16).padStart(digits, '0')
export function hexPage(bytes, page) {
  const start = page * 256
  const lines = []
  for (let offset = start; offset < Math.min(bytes.length, start + 256); offset += 16) {
    const row = bytes.subarray(offset, offset + 16)
    const values = Array.from(row, byte => hex(byte, 2)).join(' ').padEnd(47)
    const ascii = Array.from(row, byte => byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '.').join('')
    lines.push(hex(offset, 8) + '  ' + values + '  ' + ascii)
  }
  return lines.join('\n')
}
