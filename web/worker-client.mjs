export function openWorker() {
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' })
  let pending
  let closed = false
  let id = 0
  function close(reason = new Error('WASM Worker が停止しました')) {
    if (closed) return
    closed = true
    worker.terminate()
    pending?.finish(reason)
  }
  worker.onmessage = ({ data }) => {
    if (pending?.id !== data.id) return
    if (data.fatal) close(new Error(data.error))
    else pending.finish(data.error && new Error(data.error), data.result)
  }
  worker.onerror = event => {
    event.preventDefault()
    close()
  }
  worker.onmessageerror = () => close()
  return {
    get closed() { return closed },
    close,
    async run(operation, input, extra) {
      if (closed) throw new Error('WASM Worker が停止しました。作業イメージを再度開いてください。')
      if (pending) throw new Error('別のファイル操作を実行中です')
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => close(new Error('WASM Worker がタイムアウトしました')), 60_000)
        pending = {
          id: ++id,
          finish(error, value) {
            clearTimeout(timer)
            pending = undefined
            if (error) reject(error)
            else resolve(value)
          },
        }
        try { worker.postMessage({ id, operation, input, extra }) }
        catch (error) { close(error) }
      })
    },
  }
}
