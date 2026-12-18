import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { flashBackup, simulateWrite, VirtualNorBackend } from '../web/device.mjs'
import { displayName, joinPath, loadEngine, rootPath } from '../web/engine.mjs'
import { simulationProfile } from '../web/profiles.mjs'

const oracle = resolve(process.env.STUDIO_ORACLE || 'target/oracle/oracle.exe')
const wasm = readFileSync('web/studio_engine.wasm')
const dir = mkdtempSync(join(tmpdir(), 'studio-compat-'))
const c = (...args) => execFileSync(oracle, args, { encoding: 'ascii', maxBuffer: 40 * 1024 * 1024 })
const path = text => Buffer.from(text)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function rustTree(engine, parent = rootPath) {
  return engine.run('list', parent).flatMap(entry => {
    const child = joinPath(parent, entry.name)
    const name = Buffer.from(child).toString('hex')
    return entry.directory ? ['D ' + name, ...rustTree(engine, child)]
      : ['F ' + name + ' ' + Buffer.from(engine.run('read', child)).toString('hex')]
  }).sort()
}
const cTree = image => c('tree', image).trimEnd().split(/\r?\n/).map(line => /^F [0-9a-f]+$/.test(line) ? line + ' ' : line).sort()
const sizes = [128, 256, 512, 1024, 2048, 4096, 8192, 16384]
for (const kib of sizes) {
  test('fixed C v2.11.3 ↔ WASM ' + kib + ' KiB', async t => {
    const source = join(dir, kib + '-c.img')
    const output = join(dir, kib + '-wasm.img')
    c('init', source, String(kib * 1024))
    const bytes = readFileSync(source)
    const hash = digest(bytes)
    const init = performance.now()
    const engine = await loadEngine(wasm)
    const start = performance.now()
    engine.run('open', bytes)
    const mounted = performance.now()
    assert.deepEqual(rustTree(engine), cTree(source))
    assert.throws(() => engine.run('mkdir', path('/blocked')), /ReadOnly/)
    engine.run('edit')
    engine.run('mkdir', path('/work'))
    engine.run('import', path('/work/日本語'), Buffer.alloc(12345, 61))
    engine.run('replace', path('/work/日本語'), Buffer.alloc(12346, 62))
    engine.run('rename', path('/work/日本語'), path('/moved'))
    assert.throws(() => engine.run('rename', path('/moved'), path('/empty')), /EntryExists/)
    engine.run('remove', path('/empty'))
    const exported = engine.run('export')
    const finished = performance.now()
    assert.equal(exported.length, bytes.length)
    writeFileSync(output, exported)
    assert.deepEqual(rustTree(engine), cTree(output))
    assert.equal(digest(readFileSync(source)), hash)
    if (kib === 128) {
      writeFileSync('target/oracle/browser-fixture.img', bytes)
      const flash = new Uint8Array(simulationProfile.capacity).fill(0x70)
      flash.set(bytes, simulationProfile.partitions[0].offset)
      const nor = new VirtualNorBackend(flash)
      const backup = await flashBackup(nor)
      const blocks = await simulateWrite({
        nor, profile: simulationProfile, partitionId: 'littlefs', backup, edited: exported,
        remount: candidate => engine.run('inspect', candidate),
      })
      assert(blocks.length > 0 && blocks.length < 32)
    }
    c('edit', output)
    engine.run('open', readFileSync(output))
    assert.equal(displayName(engine.run('read', path('/from-c'))), 'second pass')
    assert.deepEqual(rustTree(engine), cTree(output))
    t.diagnostic(JSON.stringify({
      initMs: +(start - init).toFixed(2), verifyOpenMs: +(mounted - start).toFixed(2),
      editAndExportMs: +(finished - mounted).toFixed(2), linearMemoryBytes: engine.memoryBytes(),
    }))
  })
}

test('corrupt and truncated images leave the open session intact', async () => {
  const engine = await loadEngine(wasm)
  const source = join(dir, 'corruption.img')
  c('init', source, '131072')
  const bytes = readFileSync(source)
  engine.run('open', bytes)
  assert.throws(() => engine.run('open', bytes.subarray(0, bytes.length - 1)), /Geometry/)
  assert.throws(() => engine.run('open', Buffer.alloc(bytes.length, 0xff)))
  assert.deepEqual(engine.run('export'), new Uint8Array(bytes))
})

const readOnlyLittleDOrS = new Set([
  '29fcd151050c944097fe0a66e864d2b23d3a6de7e71f92573366af8279640f86',
  '69bba041e7b48cd4ee304414bac7b2bdd215bf348a6c7ae3aa2a6e352e653627',
])
for (const file of process.argv.slice(2)) {
  test('existing LittleDOrS image ' + file, async t => {
    const engine = await loadEngine(wasm)
    const bytes = readFileSync(file)
    const saved = digest(bytes)
    engine.run('open', bytes)
    const root = engine.run('list', rootPath)
    assert(root.length > 0)
    assert.deepEqual(rustTree(engine), cTree(file))
    if (readOnlyLittleDOrS.has(saved)) {
      assert.throws(() => engine.run('edit'), /UnsupportedUnlinkedMetadata/)
      assert.throws(() => engine.run('mkdir', path('/blocked')), /ReadOnly/)
      assert.equal(digest(engine.run('export')), saved)
      t.diagnostic('PARTIAL: RO agrees with C; RW is refused by the public core')
      return
    }
    engine.run('edit')
    engine.run('import', path('/studio-compat-test'), path('LittleDOrS compatibility'))
    const exported = join(dir, 'littledors-' + saved + '.img')
    writeFileSync(exported, engine.run('export'))
    assert.deepEqual(rustTree(engine), cTree(exported))
    assert.equal(digest(readFileSync(file)), saved)
  })
}
