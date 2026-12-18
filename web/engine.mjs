const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const encoder = new TextEncoder()
export const rootPath = encoder.encode('/')

export function joinPath(parent, name) {
  const separator = parent.length === 1 ? 0 : 1
  const path = new Uint8Array(parent.length + separator + name.length)
  path.set(parent)
  if (separator) path[parent.length] = 47
  path.set(name, parent.length + separator)
  return path
}

export function fileName(text) {
  const name = encoder.encode(text)
  if (!name.length || name.length > 255 || text === '.' || text === '..' ||
      name.includes(0) || name.includes(47)) throw new Error('ファイル名が無効です')
  if (decoder.decode(name) !== text) throw new Error('UTF-8 に変換できない名前です')
  return name
}

export function displayName(name) {
  try {
    return decoder.decode(name)
  } catch {
    return '⟨' + Array.from(name, b => b.toString(16).padStart(2, '0')).join(' ') + '⟩'
  }
}

const ops = { open: 0, list: 1, read: 2, edit: 3, mkdir: 4, remove: 5, rename: 6, import: 7, export: 8, verify: 9, inspect: 10, replace: 11, formatImage: 12, migrateImage: 13, probeEdit: 14 }

export async function loadEngine(source) {
  const { instance } = await WebAssembly.instantiate(source)
  const wasm = instance.exports
  return {
    run(operation, input = new Uint8Array(), extra) {
      if (!Object.hasOwn(ops, operation)) throw new Error('UnknownOperation')
      const size = input.length + (extra ? extra.length + 1 : 0)
      const address = wasm.reserve_input(size)
      if (!address) throw new Error('ImageLimit')
      const buffer = new Uint8Array(wasm.memory.buffer, address, size)
      buffer.set(input)
      if (extra) {
        buffer[input.length] = 0
        buffer.set(extra, input.length + 1)
      }
      const error = wasm.execute(ops[operation])
      const result = new Uint8Array(wasm.memory.buffer, wasm.output_pointer(), wasm.output_length()).slice()
      if (error) throw new Error(decoder.decode(result))
      return operation === 'list' ? decodeEntries(result) : result
    },
    memoryBytes: () => wasm.memory.buffer.byteLength,
  }
}

function decodeEntries(bytes) {
  const entries = []
  const data = new DataView(bytes.buffer)
  for (let offset = 0; offset < bytes.length;) {
    const length = data.getUint8(offset + 5)
    const end = offset + 6 + length
    if (end > bytes.length) throw new Error('InvalidDirectoryEntry')
    const name = bytes.slice(offset + 6, end)
    entries.push({ name, label: displayName(name), directory: data.getUint8(offset) === 1, size: data.getUint32(offset + 1, true) })
    offset = end
  }
  return entries
}
