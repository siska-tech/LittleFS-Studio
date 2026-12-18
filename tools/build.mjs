import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, realpath, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)))
const name = 'littlecore-littlefs-0-2-0-rc2'
const archive = join(root, 'vendor', 'littlecore-littlefs-0.2.0-rc.2.tar.gz')
const sha256 = '79058ebabd2d482d5bd1056de80b4512b4fd58708ced6e2aab5eca3128d20f9a'
if (createHash('sha256').update(await readFile(archive)).digest('hex') !== sha256) {
  throw new Error('Frozen RC.2 archive SHA-256 did not match')
}
const deps = join(root, 'target', 'deps')
await mkdir(deps, { recursive: true })
if (await realpath(deps) !== deps) throw new Error('Dependency directory resolves outside the build location')
const target = join(deps, name)
const existing = await realpath(target).catch(error => {
  if (error.code !== 'ENOENT') throw error
  return undefined
})
if (existing && existing !== target) throw new Error('Dependency checkout resolves outside the build location')
await rm(target, { recursive: true, force: true })
const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: 'inherit' })
run('tar', ['-xf', archive, '-C', deps])
if (!process.argv.includes('--extract-only')) {
  const remap = [...new Set([root, root.replaceAll('\\', '/')])].map(path => '--remap-path-prefix=' + path + '=.')
  run('cargo', ['build', '--offline', '--locked', '--release', '--target', 'wasm32-unknown-unknown',
    '--config', 'target.wasm32-unknown-unknown.rustflags=' + JSON.stringify(remap)])
  await copyFile(join(root, 'target/wasm32-unknown-unknown/release/studio_engine.wasm'), join(root, 'web/studio_engine.wasm'))
  run(process.execPath, ['tools/build-live.mjs'])
}
