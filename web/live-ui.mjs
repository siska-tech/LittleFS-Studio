import { action, download, node, renderEntries, safeFileName, sortEntries } from './explorer-dom.mjs'
import { chooseFilePort, LiveBackend, liveChild, openConfirmedFilePort } from './live-backend.mjs'
import { liveError, reconnectHint } from './live-errors.mjs'
import { connectMock, demoDevice } from './live-mock.mjs'
import { OP } from './lduf-protocol.mjs'

const $ = name => document.getElementById('live-' + name)
const status = message => { $('status').textContent = message }
const amount = value => value === null ? '不明' : `${value.toLocaleString()} B`
const mock = demoDevice()
let active
let path = '/'
let rows = []
let selections = new Set()
let volume
let space
let job

function assertCurrent(ticket) {
  if (active !== ticket || ticket.closing) throw new DOMException('旧セッション', 'AbortError')
}

function writeEnabled(operation) {
  return Boolean(active?.backend?.canWrite(path, operation))
}

function setControls() {
  const connected = Boolean(active?.backend) && !active.closing && !active.backend.closed
  const selected = rows.filter(entry => selections.has(entry.path))
  const entry = selected.length === 1 ? selected[0] : undefined
  const ready = connected && !job
  $('choose').disabled = $('mock-ro').disabled = $('mock-rw').disabled = Boolean(active)
  $('disconnect').disabled = !active || active.closing
  $('confirm-port').hidden = active?.phase !== 'selected'
  $('connect').disabled = active?.phase !== 'selected' || !$('file-cdc').checked
  $('device').hidden = !connected
  $('explorer').hidden = !connected
  $('refresh').disabled = !ready || !volume || !active.backend.supports(OP.LIST_DIR)
  $('download').disabled = !ready || !entry || entry.directory || !active.backend.canDownload
  $('details').disabled = !ready || !entry || !active.backend.supports(OP.STAT)
  $('upload').disabled = !ready || !writeEnabled(OP.BEGIN_WRITE)
  $('mkdir').disabled = !ready || !writeEnabled(OP.MKDIR)
  $('rename').disabled = !ready || !entry || entry.directory || entry.readOnly || !writeEnabled(OP.RENAME)
  $('remove').disabled = !ready || !selected.length ||
    selected.some(item => item.readOnly || !active.backend.canWrite(item.path, OP.REMOVE))
  $('cancel').disabled = !job?.transfer || job.committing || job.controller.signal.aborted
}

function renderRows() {
  renderEntries($('entries'), rows, {
    query: $('search').value.toLocaleLowerCase(),
    key: entry => entry.path,
    selections,
    busy: Boolean(job),
    select(id, checked) {
      if (checked) selections.add(id)
      else selections.delete(id)
      $('entry-info').hidden = true
      setControls()
    },
    open(entry) {
      if (entry.directory) void work(ctx => navigate(ctx, entry.path))
      else {
        selections = new Set([entry.path])
        renderRows()
        setControls()
        void showDetails(entry)
      }
    },
  })
}

function renderBrowser() {
  const links = active?.backend?.volumes ?? []
  $('volumes').replaceChildren(...links.map(item => {
    const access = item.writableRoot ? `RW ${item.writableRoot}` : 'RO'
    const button = action(`${item.root} · ${item.driver} · ${access}`, () => work(ctx => navigate(ctx, item.root)))
    button.disabled = Boolean(job)
    if (item.id === volume?.id) button.setAttribute('aria-current', 'true')
    const li = node('li', '')
    li.append(button)
    return li
  }))
  $('total').textContent = amount(space?.total ?? null)
  $('free').textContent = amount(space?.free ?? null)
  const knownUsage = Number.isSafeInteger(space?.total) && Number.isSafeInteger(space?.free) && space.free <= space.total
  $('usage').hidden = !knownUsage
  $('used').textContent = knownUsage ? amount(space.total - space.free) : ''
  $('crumb').replaceChildren()
  if (volume) {
    $('crumb').append(action(volume.root, () => work(ctx => navigate(ctx, volume.root))))
    let parent = volume.root
    const suffix = path.slice(volume.root === '/' ? 1 : volume.root.length + 1)
    for (const name of suffix.split('/').filter(Boolean)) {
      parent = liveChild(parent, name)
      const target = parent
      $('crumb').append(action(name, () => work(ctx => navigate(ctx, target))))
    }
  }
  renderRows()
  setControls()
}

function resetBrowser() {
  rows = []
  selections = new Set()
  volume = space = undefined
  path = '/'
  $('search').value = ''
  $('entry-info').hidden = true
  $('transfer').hidden = true
  $('file-cdc').checked = false
  renderBrowser()
}

function volumeFor(backend, target) {
  return backend.volumes.find(item => item.root !== '/' && (item.root === target || target.startsWith(item.root + '/'))) ??
    backend.volumes.find(item => item.root === '/')
}

async function navigate(ctx, target) {
  const nextVolume = volumeFor(ctx.backend, target)
  const nextRows = await ctx.backend.list(target, ctx.signal)
  const nextSpace = await ctx.backend.space(nextVolume.id)
  ctx.check()
  volume = nextVolume
  space = nextSpace
  path = target
  rows = sortEntries(nextRows)
  selections = new Set()
  $('entry-info').hidden = true
  renderBrowser()
}

function transferProgress(ctx, label) {
  const started = performance.now()
  let lastDraw = -Infinity
  return (done, total, stage) => {
    ctx.check()
    if (ctx.signal.aborted) return
    job.committing = stage === 'commit'
    const now = performance.now()
    if (done !== 0 && done !== total && !job.committing && now - lastDraw < 100) return
    lastDraw = now
    $('transfer').hidden = false
    $('progress').max = Math.max(1, total)
    $('progress').value = total ? done : 1
    const rate = Math.round(done * 1000 / Math.max(1, now - started))
    $('speed').textContent = `${label} · ${amount(done)} / ${amount(total)} · ${amount(rate)}/s${job.committing ? ' · COMMIT 検証中' : ''}`
    setControls()
  }
}

async function work(operation, transfer = false) {
  const ticket = active
  if (!ticket?.backend || ticket.backend.closed || job || ticket.closing) return
  const current = { controller: new AbortController(), transfer, committing: false }
  const context = {
    backend: ticket.backend, signal: current.controller.signal, check: () => assertCurrent(ticket),
  }
  job = current
  $('transfer').hidden = true
  renderBrowser()
  try {
    await operation(context)
  } catch (error) {
    if (ticket === active && !ticket.closing) {
      const closed = ticket.backend.closed
      const failure = liveError(error, 'operation', closed && !ticket.mock)
      const message = closed && current.committing
        ? failure + ' COMMIT の結果は再接続後に一覧で確認してください。'
        : failure
      if (closed) await retire(ticket, message)
      else status(message)
    }
  } finally {
    if (job === current) {
      job = undefined
      renderBrowser()
    }
  }
}

function showIdentity(ticket) {
  const { info } = ticket.backend
  $('device-name').textContent = info.name
  $('mcu').textContent = info.mcu
  $('firmware').textContent = info.firmware ?? '不明（LDUF v1 で未提供）'
  $('protocol').textContent = 'LDUF v' + info.version
  const mode = { 1: 'RO', 2: 'RW', 3: 'Maintenance' }[info.mode]
  $('mode').textContent = ticket.mock ? `Mock ${mode}` : mode === 'RO' ? 'RO' : `${mode}（Studio は RO 権限）`
  $('link').textContent = ticket.mock ? `Mock ${mode} · 仮想機器` : '実機 · CDC ACM'
  $('link').dataset.mock = String(ticket.mock)
}

async function attach(ticket, connection) {
  try {
    const backend = await connection
    if (active !== ticket || ticket.closing) {
      await backend.close()
      return
    }
    ticket.backend = backend
    ticket.phase = 'connected'
    showIdentity(ticket)
    $('guide').open = false
    const first = backend.volumes[0]
    status(first ? 'HELLO と能力交渉に成功しました。' : '接続済み。マウントされたボリュームはありません。')
    if (first) await work(ctx => navigate(ctx, first.root))
    else renderBrowser()
  } catch (error) {
    if (active === ticket && !ticket.closing) await retire(ticket, liveError(error, 'connect', !ticket.mock))
  }
}

async function retire(ticket, message, graceful = false) {
  if (active !== ticket || ticket.closing) return
  ticket.closing = true
  ticket.port?.removeEventListener?.('disconnect', ticket.onDisconnect)
  const busy = Boolean(job)
  job?.controller.abort()
  job = undefined
  ticket.phase = 'closing'
  resetBrowser()
  $('link').textContent = '切断中'
  $('link').dataset.mock = 'false'
  status(message)
  try {
    if (!ticket.backend) await ticket.transport?.close()
    else if (graceful && !busy) await ticket.backend.disconnect()
    else await ticket.backend.close()
  } catch (error) {
    if (graceful) status(liveError(error, 'operation', !ticket.mock))
  } finally {
    active = undefined
    $('link').textContent = '未接続'
    setControls()
  }
}

$('choose').onclick = async () => {
  if (active) return
  const ticket = { phase: 'choosing', mock: false }
  active = ticket
  setControls()
  try {
    const port = await chooseFilePort()
    if (active !== ticket) return
    ticket.phase = 'selected'
    ticket.port = port
    ticket.onDisconnect = () => void retire(ticket, 'USB 接続が失われました。抜線または USB reset を確認してください。 ' + reconnectHint)
    port.addEventListener?.('disconnect', ticket.onDisconnect, { once: true })
    $('link').textContent = 'CDC 選択済み · 端末側の許可を確認'
    status('File CDC はサービス停止中も列挙されます。端末で USBFILE RO を実行し、ファイル用 COM 番号を確認してください。')
    setControls()
  } catch (error) {
    if (active === ticket) await retire(ticket, liveError(error, 'chooser'))
  }
}
$('file-cdc').onchange = setControls

$('connect').onclick = () => {
  const ticket = active
  if (ticket?.phase !== 'selected' || !$('file-cdc').checked) return
  ticket.phase = 'connecting'
  setControls()
  $('link').textContent = 'File CDC · DTR 起動待ち'
  status('ファイル用 CDC を開き、DTR を上げてサービスを開始します…')
  const connection = openConfirmedFilePort(ticket.port, true).then(async transport => {
    if (active !== ticket || ticket.closing) {
      await transport.close()
      throw new DOMException('接続をキャンセルしました', 'AbortError')
    }
    ticket.transport = transport
    $('link').textContent = 'CDC 接続済み · HELLO 待ち'
    status('HELLO と能力交渉を実行しています…')
    return LiveBackend.connect(transport)
  })
  void attach(ticket, connection)
}
$('disconnect').onclick = () => {
  const ticket = active
  if (!ticket) return
  const message = ticket.mock ? 'Mock を切断しました。' : '切断しました。 ' + reconnectHint
  const duringCommit = job?.committing ? ' COMMIT の結果は再接続後に一覧で確認してください。' : ''
  void retire(ticket, message + duringCommit, true)
}
for (const [id, mode] of [['mock-ro', 1], ['mock-rw', 2]]) {
  $(id).onclick = () => {
    if (active) return
    const ticket = { phase: 'connecting', mock: true }
    active = ticket
    setControls()
    status('Mock に接続しています…')
    void attach(ticket, Promise.resolve().then(() => connectMock(mock, mode)))
  }
}

function selectedEntry() { return rows.find(entry => selections.has(entry.path)) }
$('search').oninput = renderRows
$('refresh').onclick = () => work(ctx => navigate(ctx, path))
$('cancel').onclick = () => {
  if (!job?.transfer || job.committing) return
  job.controller.abort()
  status('転送をキャンセルしています。実行中の応答を待っています…')
  setControls()
}
function showDetails(entry) {
  return work(async ctx => {
    const stat = await ctx.backend.stat(entry.path)
    ctx.check()
    $('entry-info').textContent = `${entry.path} · ${stat.directory ? 'フォルダー' : amount(stat.size)} · ${stat.readOnly ? 'RO' : 'RW'}`
    $('entry-info').hidden = false
  })
}
$('details').onclick = () => { const entry = selectedEntry(); if (entry) void showDetails(entry) }

$('download').onclick = () => {
  const entry = selectedEntry()
  if (!entry || entry.directory) return
  void work(async ctx => {
    status('ダウンロード中…')
    const result = await ctx.backend.download(entry.path, {
      signal: ctx.signal, progress: transferProgress(ctx, entry.label),
    })
    ctx.check()
    ctx.signal.throwIfAborted()
    download(result.blob, safeFileName(entry))
    status(`検証済み · ${amount(result.size)} · CRC-32 ${result.crc32.toString(16).padStart(8, '0')}`)
  }, true)
}

function addFiles(files) {
  return work(async ctx => {
    const outcomes = []
    let stopped = false
    for (const file of files) {
      if (ctx.signal.aborted) {
        stopped = true
        break
      }
      try {
        status(`送信中 · ${file.name}`)
        await ctx.backend.upload(liveChild(path, file.name), file, {
          signal: ctx.signal, progress: transferProgress(ctx, file.name),
        })
        ctx.check()
        outcomes.push(`${file.name} · 検証済み`)
      } catch (error) {
        ctx.check()
        outcomes.push(`${file.name} · ${liveError(error, 'operation')}`)
        if (ctx.backend.closed) throw error
        if (ctx.signal.aborted) {
          stopped = true
          break
        }
      }
    }
    ctx.check()
    job.committing = false
    job.transfer = false
    setControls()
    // A cancelled transfer may follow earlier committed files in the same batch.
    await navigate({ ...ctx, signal: undefined }, path)
    ctx.check()
    status((stopped ? ['転送をキャンセルしました。'] : []).concat(outcomes).join('\n'))
  }, true)
}
$('upload').onchange = () => {
  const files = Array.from($('upload').files)
  $('upload').value = ''
  if (files.length && writeEnabled(OP.BEGIN_WRITE)) void addFiles(files)
}
const dropRegion = $('explorer')
dropRegion.ondragover = event => {
  if (!event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = !job && writeEnabled(OP.BEGIN_WRITE) ? 'copy' : 'none'
}
dropRegion.ondrop = event => {
  if (!event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  if (!job && writeEnabled(OP.BEGIN_WRITE)) void addFiles(Array.from(event.dataTransfer.files))
}

$('mkdir').onclick = () => work(async ctx => {
  const name = prompt('新しいフォルダー名')
  if (name === null) return
  await ctx.backend.mkdir(liveChild(path, name))
  await navigate(ctx, path)
  status('フォルダーを作成しました。')
})
$('rename').onclick = () => work(async ctx => {
  const entry = selectedEntry()
  if (!entry) return
  const name = prompt('新しいファイル名', entry.name)
  if (name === null || name === entry.name) return
  await ctx.backend.rename(entry.path, liveChild(path, name))
  await navigate(ctx, path)
  status('名前を変更しました。')
})
$('remove').onclick = () => work(async ctx => {
  const entries = rows.filter(item => selections.has(item.path))
  if (!entries.length || !confirm(`${entries.length} 件を削除しますか？`)) return
  const outcomes = []
  for (const entry of entries) {
    try {
      await ctx.backend.remove(entry.path)
      outcomes.push(`${entry.label} · 削除済み`)
    } catch (error) {
      if (ctx.backend.closed) throw error
      outcomes.push(`${entry.label} · ${liveError(error, 'operation')}`)
    }
    ctx.check()
  }
  await navigate(ctx, path)
  status(outcomes.join('\n'))
})

addEventListener('pagehide', () => {
  if (active) void retire(active, '')
})
setControls()
