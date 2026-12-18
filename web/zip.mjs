const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let word = i
  for (let bit = 0; bit < 8; bit++) word = (word >>> 1) ^ (word & 1 ? 0xedb88320 : 0)
  return word
})

function crc32(bytes) {
  let crc = 0xffffffff
  for (const value of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ value) & 255]
  return crc ^ 0xffffffff
}

// ZIP32 store mode. Callers supply relative paths with safe components.
export function zip(entries) {
  const local = []
  const central = []
  let offset = 0
  let centralSize = 0
  for (const { path, bytes, directory } of entries) {
    const name = new TextEncoder().encode(path)
    const nameLength = name.length
    const crc = crc32(bytes)
    const item = new DataView(new ArrayBuffer(30))
    item.setUint32(0, 0x04034b50, true)
    item.setUint16(4, 20, true)
    item.setUint16(6, 0x0800, true)
    item.setUint16(12, 33, true)
    item.setUint32(14, crc, true)
    item.setUint32(18, bytes.length, true)
    item.setUint32(22, bytes.length, true)
    item.setUint16(26, nameLength, true)
    local.push(item.buffer, name, bytes)

    const record = new DataView(new ArrayBuffer(46))
    record.setUint32(0, 0x02014b50, true)
    record.setUint16(4, 20, true)
    new Uint8Array(record.buffer, 6, 24).set(new Uint8Array(item.buffer, 4, 24))
    if (directory) record.setUint32(38, 16, true)
    record.setUint32(42, offset, true)
    central.push(record.buffer, name)
    centralSize += 46 + nameLength
    offset += 30 + nameLength + bytes.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, centralSize, true)
  end.setUint32(16, offset, true)
  return new Blob([...local, ...central, end.buffer], { type: 'application/zip' })
}
