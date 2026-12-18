import { loadEngine } from './engine.mjs'
import { migrateVerified } from './migration.mjs'

const engine = fetch('./studio_engine.wasm').then(async response => {
  if (!response.ok) throw new Error('studio_engine.wasm をビルドしてください')
  return loadEngine(await response.arrayBuffer())
})

addEventListener('message', async ({ data }) => {
  const { id, operation, input, extra } = data
  try {
    const loaded = await engine
    const result = operation === 'migrateImage'
      ? await migrateVerified(loaded)
      : loaded.run(operation, input, extra)
    postMessage({ id, result }, result instanceof Uint8Array ? [result.buffer] : [])
  } catch (error) {
    postMessage({ id, error: error.message, fatal: error instanceof WebAssembly.RuntimeError })
  }
})
