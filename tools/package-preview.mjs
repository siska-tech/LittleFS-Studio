import { execFileSync } from 'node:child_process'
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { auditPublicBytes, sha256 } from './public-audit.mjs'

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)))
const release = join(root, 'target', 'preview')
await mkdir(release, { recursive: true })
if (await realpath(release) !== release) throw new Error('Preview path must be inside the workspace')
const folder = 'littlefs-studio-0.1.0-preview'
const output = join(release, folder)
const previous = await realpath(output).catch(error => {
  if (error.code !== 'ENOENT') throw error
})
if (previous && previous !== output) throw new Error('Unexpected Preview output path')
const files = new Map()
const get = path => readFile(join(root, path))
const site = (await get('release/site-files.txt')).toString().trim().split(/\r?\n/)
for (const filename of site) {
  if (!/^[a-z0-9_-]+\.(?:mjs|css|html|wasm)$/.test(filename) || files.has('web/' + filename)) {
    throw new Error('Unexpected Preview asset: ' + filename)
  }
  files.set('web/' + filename, await get('web/' + filename))
}
const html = files.get('web/index.html')?.toString()
if (!html?.includes('<html lang="en">') || !html.includes('./live-ui.mjs') || !files.has('web/live-ui.mjs')) {
  throw new Error('Build the allowlisted public snapshot before Preview packaging')
}
for (const name of ['LICENSE', 'NOTICE.md', 'README.md', 'README.ja.md', 'CHANGELOG.md',
  'release/QUALIFICATION.md', 'release/MAINTENANCE.md', 'docs/preview.png', 'tools/server.mjs', 'tools/serve.mjs',
  'vendor/lduf/LICENSE', 'vendor/lduf/PROVENANCE.md', 'vendor/lduf/USB-FILE-PROTOCOL.md',
  'vendor/lduf/USB-FILE-ERRORS.md', 'vendor/lduf/USB-FILE-SECURITY.md',
  'vendor/lduf/golden.hex', 'vendor/lduf/golden.hex.license']) {
  files.set(name, await get(name))
}
files.set('web/.nojekyll', Buffer.alloc(0))
for (const name of ['LICENSE', 'LICENSE-BSD-3-Clause', 'NOTICE']) {
  const contents = await get('target/deps/littlecore-littlefs-0-2-0-rc2/' + name)
  files.set('web/LittleCore-LittleFS-' + name, contents)
}
files.set('web/LICENSE', files.get('LICENSE'))
files.set('web/NOTICE.md', files.get('NOTICE.md'))
files.set('web/LDUF-LICENSE', files.get('vendor/lduf/LICENSE'))
const compiler = execFileSync('rustc', ['--version'], { cwd: root, encoding: 'utf8' }).trim()
files.set('BUILD-PROVENANCE.txt', Buffer.from([
  'LittleFS Studio 0.1.0 Preview',
  'Rust toolchain: ' + compiler,
  'LittleCore-LittleFS commit: aa7e990593fe54171e51bddf3e4ce3ec09c3bb4c',
  'Frozen source SHA-256: 79058ebabd2d482d5bd1056de80b4512b4fd58708ced6e2aab5eca3128d20f9a',
  'WASM SHA-256: ' + sha256(files.get('web/studio_engine.wasm')),
  ''].join('\n')))
const names = [...files.keys()].sort()
for (const name of names) {
  auditPublicBytes(name, files.get(name))
}
files.set('SHA256SUMS', Buffer.from(names.map(name => sha256(files.get(name)) + '  ' + name).join('\n') + '\n'))

// Standard ustar entries with fixed metadata. The archive is invariant to build paths and times.
function archiveEntry(name, bytes) {
  const header = Buffer.alloc(512)
  const octal = (value, offset, length) =>
    header.write(value.toString(8).padStart(length - 1, '0') + '\0', offset, length, 'ascii')
  if (Buffer.byteLength(name) > 100) throw new Error('Archive path too long: ' + name)
  header.write(name, 0, 100)
  octal(0o644, 100, 8)
  octal(0, 108, 8)
  octal(0, 116, 8)
  octal(bytes.length, 124, 12)
  octal(0, 136, 12)
  header.fill(32, 148, 156)
  header[156] = 48
  header.write('ustar\0' + '00', 257)
  const checksum = header.reduce((sum, byte) => sum + byte, 0)
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
  return [header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]
}
await rm(output, { recursive: true, force: true })
const entries = []
for (const name of [...files.keys()].sort()) {
  const bytes = files.get(name)
  const path = join(output, name)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes)
  entries.push(...archiveEntry(folder + '/' + name, bytes))
}
const archive = gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]), { level: 9 })
const filename = folder + '.tar.gz'
await writeFile(join(release, filename), archive)
await writeFile(join(release, filename + '.sha256'), sha256(archive) + '  ' + filename + '\n')
console.log('Preview SHA-256 ' + sha256(archive))
