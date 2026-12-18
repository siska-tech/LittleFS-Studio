import { sha256 } from './device.mjs'
import { joinPath, rootPath } from './engine.mjs'
import { maxImageSize } from './image-geometry.mjs'

// The Rust adapter already compares the bytes. Independently compare a
// manifest keyed by raw path bytes, with a SHA-256 for each file.
async function manifest(engine) {
  const paths = new Map()
  const dirs = [rootPath]
  let remaining = maxImageSize
  while (dirs.length) {
    const parent = dirs.pop()
    for (const entry of engine.run('list', parent)) {
      const path = joinPath(parent, entry.name)
      const key = path.join(',')
      if (paths.size >= 8192 || paths.has(key)) throw new Error('MigrationTraversalLimit')
      if (entry.directory) {
        dirs.push(path)
        paths.set(key, 'directory')
      } else {
        remaining -= entry.size
        if (remaining < 0) throw new Error('MigrationFileBytesLimit')
        const data = engine.run('read', path)
        if (data.length !== entry.size) throw new Error('MigrationFileSizeMismatch')
        paths.set(key, `${entry.size}:${await sha256(data)}`)
      }
    }
  }
  return paths
}

export async function migrateVerified(engine) {
  const before = await manifest(engine)
  engine.run('migrateImage')
  engine.run('verify')
  const after = await manifest(engine)
  if (before.size !== after.size ||
      Array.from(before).some(([path, value]) => after.get(path) !== value)) {
    throw new Error('MigrationManifestMismatch')
  }
  return before.size
}
