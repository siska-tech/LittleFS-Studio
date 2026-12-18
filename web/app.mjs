import { blockDiff, flashBackup, sha256, simulateWrite, VirtualNorBackend, workingCopy } from './device.mjs'
import { imageGeometry, imageSizes, maxImageSize } from './image-geometry.mjs'
import { openWorker } from './worker-client.mjs'
import { displayName, fileName, joinPath, rootPath } from './engine.mjs'
import { action, download, node, renderEntries, safeFileName, sortEntries } from './explorer-dom.mjs'
import { showFile } from './file-preview.mjs'
import { tr } from './preferences.mjs'
import { choosePico, permittedPicos, PicoPicobootBackend } from './picoboot.mjs'
import { littleDOrSProfile, referenceBoards, simulationProfile } from './profiles.mjs'
import { zip } from './zip.mjs'

const $ = id => document.getElementById(id)
let lastStatus = ''
const status = message => { lastStatus = message; $('status').textContent = tr(message) }
let active
let cancelCandidate
const run = (operation, input, extra) => active.run(operation, input, extra)

let image
let editable = false
let dirty = false
let verified = false
let busy = false
let cursor = []
let rows = []
let selections = new Set()
const tree = new Map()
let preview
let deviceSession
let deviceBackup
let deviceAbort

function openView(view) {
  closeContext()
  $('image').removeAttribute('data-drop')
  $('status').hidden = view === 'live'
  for (const element of document.querySelectorAll('[data-view]')) {
    const visible = element.dataset.view === view
    element.setAttribute('aria-pressed', String(visible))
    $(element.dataset.view).hidden = !visible
  }
}
for (const element of document.querySelectorAll('[data-view]')) {
  element.onclick = () => openView(element.dataset.view)
}

function pathOf(parts = cursor) {
  return parts.reduce((parent, name) => joinPath(parent, name), rootPath)
}
const labelPath = parts => '/' + parts.map(displayName).join('/')
const key = name => name.join(',')
const selected = () => rows.filter(row => selections.has(key(row.name)))

function update() {
  const usable = image && !active.closed
  for (const element of document.querySelectorAll('[data-image]')) element.disabled = busy || !usable
  for (const element of document.querySelectorAll('[data-edit]')) element.disabled = busy || !usable || !editable
  for (const element of document.querySelectorAll('[data-selection]')) element.disabled = busy || !usable || !selections.size
  for (const element of document.querySelectorAll('[data-edit-selection]')) element.disabled = busy || !usable || !editable || !selections.size
  $('edit').disabled ||= editable
  $('edit').textContent = image?.legacy ? tr('コピー移行') : tr('編集開始')
  $('move').disabled ||= selections.size !== 1
  $('inspect-file').disabled ||= selections.size !== 1 || selected()[0]?.directory
  const visible = filteredRows()
  const marked = visible.filter(entry => selections.has(key(entry.name))).length
  $('image-select-all').disabled = busy || !visible.length
  $('image-select-all').checked = !!visible.length && marked === visible.length
  $('image-select-all').indeterminate = marked > 0 && marked < visible.length
  $('discard').disabled ||= !dirty
  $('open').disabled = busy
  $('new-image').disabled = busy
  $('open-sample').disabled = busy
  $('cancel-candidate').hidden = !cancelCandidate
  $('preview').disabled = busy || !usable || image.legacy || ['new', 'migrated'].includes(image.kind)
  $('simulate').disabled = busy || !usable || !preview
  if (image) {
    const name = image.label + (image.kind === 'migrated' ? tr('（移行コピー）', ' (migrated copy)') : '')
    const mode = !usable ? tr('Worker 停止', 'Worker stopped') :
      editable ? tr('編集モード · RW', 'Editing · RW') : tr('読み取り専用 · RO', 'Read-only · RO')
    const unsaved = dirty ? tr(' · 作業コピーに変更あり', ' · Unsaved working copy') : ''
    $('source').textContent = `${name} · ${image.original.length.toLocaleString()} bytes · ${mode}${unsaved}`
  }
  $('image-facts').hidden = !image
  if (image) {
    $('image-capacity').textContent = `${image.original.length.toLocaleString()} B`
    $('image-integrity').textContent = verified ? tr('検証済み', 'Verified') : tr('未検証', 'Unchecked')
  }
}

async function task(work) {
  if (busy) return
  busy = true
  update()
  try {
    await work()
  } catch (error) {
    status(error.message)
  } finally {
    busy = false
    update()
  }
}

function renderTree() {
  function branch(parts) {
    const entries = tree.get(key(pathOf(parts))) || []
    const list = node('ul', '')
    for (const entry of entries) {
      const target = [...parts, entry.name]
      const item = node('li', '')
      item.append(action(entry.label, () => task(() => navigate(target))))
      if (tree.has(key(pathOf(target)))) item.append(branch(target))
      list.append(item)
    }
    return list
  }
  const root = node('li', '')
  root.append(action('/', () => task(() => navigate([]))), branch([]))
  $('tree').replaceChildren(root)
}

function renderRows() {
  renderEntries($('entries'), rows, {
    query: $('search').value.toLocaleLowerCase(),
    key: entry => key(entry.name),
    selections,
    select(id, checked) {
      if (checked) selections.add(id)
      else selections.delete(id)
      update()
    },
    open: entry => task(() => entry.directory
      ? navigate([...cursor, entry.name])
      : extractEntry(entry)),
    context: openContext,
  })
}
function filteredRows() {
  const query = $('search').value.toLocaleLowerCase()
  return rows.filter(entry => entry.label.toLocaleLowerCase().includes(query))
}
$('search').oninput = () => { renderRows(); update() }
$('image-select-all').onchange = () => {
  for (const entry of filteredRows()) {
    if ($('image-select-all').checked) selections.add(key(entry.name))
    else selections.delete(key(entry.name))
  }
  renderRows()
  update()
}
const contextMenu = $('image-context')
let contextAnchor
function closeContext(restore = false) {
  contextMenu.hidden = true
  if (restore) contextAnchor?.focus()
  contextAnchor = undefined
}
function openContext(event, entry, anchor) {
  if (busy || !image) return
  const id = key(entry.name)
  if (!selections.has(id)) {
    selections = new Set([id])
    for (const checkbox of $('entries').querySelectorAll('input[type=checkbox]')) {
      checkbox.checked = checkbox === anchor.closest('tr').querySelector('input')
    }
  }
  update()
  const proxy = (label, target) => {
    const item = action(label, () => { closeContext(); $(target).click() })
    item.disabled = $(target).disabled
    return item
  }
  contextAnchor = anchor
  contextMenu.replaceChildren(proxy(tr('ファイルを検査'), 'inspect-file'), proxy(tr('抽出'), 'extract'),
    proxy(tr('移動・改名'), 'move'), proxy(tr('削除'), 'remove'))
  const rect = anchor.getBoundingClientRect()
  contextMenu.hidden = false
  contextMenu.style.left = Math.max(0, Math.min(event.clientX ?? rect.left, innerWidth - contextMenu.offsetWidth)) + 'px'
  contextMenu.style.top = Math.max(0, Math.min(event.clientY ?? rect.bottom, innerHeight - contextMenu.offsetHeight)) + 'px'
  contextMenu.querySelector('button:not(:disabled)')?.focus()
}
document.addEventListener('pointerdown', event => {
  if (!contextMenu.hidden && !contextMenu.contains(event.target)) closeContext()
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !contextMenu.hidden) closeContext(true)
})

async function navigate(parts) {
  showDirectory(parts, await run('list', pathOf(parts)))
}

function showDirectory(parts, entries) {
  cursor = parts
  rows = sortEntries(entries)
  tree.set(key(pathOf(parts)), rows.filter(entry => entry.directory))
  selections = new Set()
  $('crumb').replaceChildren(action('/', () => task(() => navigate([]))),
    ...parts.map((name, i) => action(displayName(name), () => task(() => navigate(parts.slice(0, i + 1))))))
  renderRows()
  renderTree()
}

function clearPreview() {
  preview = undefined
  $('diff').textContent = ''
}
function canSwitch() {
  return !dirty || confirm(tr('現在の作業コピーを閉じますか？', 'Close the current working copy and discard unsaved changes?'))
}

async function stage(prepare) {
  const candidate = openWorker()
  cancelCandidate = () => candidate.close(new DOMException('処理をキャンセルしました', 'AbortError'))
  update()
  try {
    const next = await prepare(candidate)
    if (!next) {
      status('処理をキャンセルしました')
      return
    }
    const entries = await candidate.run('list', rootPath)
    const previous = active
    active = candidate
    image = next.image
    editable = next.editable
    dirty = next.dirty
    verified = Boolean(next.verified)
    tree.clear()
    clearPreview()
    showDirectory([], entries)
    status(next.message)
    openView('image')
    previous?.close()
  } finally {
    cancelCandidate = undefined
    if (active !== candidate) candidate.close()
  }
}

function legacyChoice() {
  const dialog = $('legacy-choice')
  dialog.returnValue = 'cancel'
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true })
    dialog.showModal()
  })
}

async function migrate(candidate, source) {
  status('別のイメージにコピーし、各ファイルの SHA-256 を照合しています')
  let count
  try {
    count = await candidate.run('migrateImage')
  } catch (error) {
    throw new Error(tr('コピー移行を完了できませんでした', 'Copy migration failed') + ' · ' + error.message, { cause: error })
  }
  const base = await candidate.run('export')
  const hash = await sha256(source.original)
  if (hash !== source.hash) throw new Error('原本 SHA-256 が一致しません')
  if (base.length !== source.original.length) throw new Error('移行先の容量が一致しません')
  const outputHash = await sha256(base)
  return {
    image: { ...source, kind: 'migrated', legacy: false, base },
    editable: true,
    dirty: true,
    verified: true,
    message: tr(`コピー移行完了 · ${count} 項目を照合\n原本 SHA-256 ${hash}\n移行先 SHA-256 ${outputHash}`,
      `Copy migrated · ${count} entries checked\nOriginal SHA-256 ${hash}\nCopy SHA-256 ${outputHash}`),
  }
}

const legacyError = error => error.message === 'Read(UnsupportedUnlinkedMetadata)'

async function switchImage(original, label, kind = 'file') {
  if (!canSwitch()) return
  await stage(async candidate => {
    const hash = await sha256(original)
    await candidate.run('open', original)
    const source = { original, label, hash, kind }
    try {
      await candidate.run('probeEdit')
    } catch (error) {
      if (legacyError(error)) {
        source.legacy = true
        const choice = await legacyChoice()
        if (choice === 'migrate') return migrate(candidate, source)
        if (choice !== 'read') return
      } else if (candidate.closed) {
        throw error
      }
      // A readable canonical image can still be outside the RW profile.
    }
    return { image: source, editable: false, dirty: false, message: tr('原本 SHA-256', 'Original SHA-256') + ' ' + hash }
  })
}

async function openFile(file) {
  if (!file || file.size > maxImageSize) throw new Error('16 MiB 以下の LittleFS イメージを選択してください')
  await switchImage(new Uint8Array(await file.arrayBuffer()), file.name)
}

async function extractEntry(entry) {
  const bytes = await run('read', joinPath(pathOf(), entry.name))
  download(bytes, safeFileName(entry))
}
$('inspect-file').onclick = () => task(async () => {
  const [entry] = selected()
  if (!entry || entry.directory) return
  const name = joinPath(pathOf(), entry.name)
  const bytes = await run('read', name)
  await showFile(entry, bytes, editable ? async next => {
    await modify('replace', name, next)
    await refresh()
    update()
    status('テキストを作業コピーに適用しました。別名保存で出力できます。')
  } : undefined)
})
async function extractSelected() {
  const items = selected()
  if (items.length === 1 && !items[0].directory) {
    await extractEntry(items[0])
    return
  }
  const entries = []
  const paths = new Set()
  let totalBytes = 0
  async function walk(children, parent, prefix) {
    for (const entry of children) {
      const path = prefix + safeFileName(entry)
      const compare = path.normalize('NFC').toLowerCase()
      if (paths.has(compare)) throw new Error('抽出先でファイル名が重複します')
      paths.add(compare)
      if (entries.length >= 8192) throw new Error('抽出項目数の上限です')
      const child = joinPath(parent, entry.name)
      if (entry.directory) {
        entries.push({ path: path + '/', bytes: new Uint8Array(), directory: true })
        await walk(await run('list', child), child, path + '/')
      } else {
        totalBytes += entry.size
        if (totalBytes > maxImageSize) throw new Error('抽出サイズの上限です')
        entries.push({ path, bytes: await run('read', child), directory: false })
      }
    }
  }
  await walk(items, pathOf(), '')
  download(zip(entries), 'littlefs-export.zip')
}

const preset = $('format-size')
const custom = $('format-custom')
for (const kib of imageSizes) {
  preset.add(new Option(kib < 1024 ? `${kib} KiB` : `${kib / 1024} MiB`, String(kib)), preset.options.length - 1)
}

preset.value = '128'

function selectedGeometry() {
  return imageGeometry(preset.value === 'custom' ? custom.value : preset.value)
}

function showGeometry() {
  $('format-custom-label').hidden = preset.value !== 'custom'
  try {
    const { bytes, blocks, blockSize, programSize } = selectedGeometry()
    $('geometry').textContent = `${bytes.toLocaleString()} bytes · ${blocks.toLocaleString()} ${tr('ブロック', 'blocks')} × ${blockSize.toLocaleString()} B · Program ${programSize} B`
    $('format-create').disabled = false
  } catch (error) {
    $('geometry').textContent = tr(error.message)
    $('format-create').disabled = true
  }
}

$('new-image').onclick = () => {
  if (!canSwitch()) return
  showGeometry()
  $('new-image-dialog').showModal()
}
preset.onchange = custom.oninput = showGeometry
$('format-create').onclick = () => task(async () => {
  const { input, bytes } = selectedGeometry()
  $('new-image-dialog').close()
  await stage(async candidate => {
    status('新規イメージを初期化しています')
    await candidate.run('formatImage', input)
    await candidate.run('verify')
    const original = await candidate.run('export')
    if (original.length !== bytes) throw new Error('初期化後の容量が一致しません')
    const hash = await sha256(original)
    return {
      image: { original, hash, label: 'littlefs-new.img', kind: 'new' },
      editable: true,
      dirty: true,
      verified: true,
      message: tr(`新規イメージを初期化し、再マウントを検証しました\n初期 SHA-256 ${hash}`,
        `Image formatted and remount verified\nInitial SHA-256 ${hash}`),
    }
  })
})
$('open-sample').onclick = () => task(async () => {
  if (!canSwitch()) return
  await stage(async candidate => {
    const text = new TextEncoder()
    await candidate.run('formatImage', imageGeometry('128').input)
    await candidate.run('mkdir', text.encode('/examples'))
    await candidate.run('import', text.encode('/README.txt'),
      text.encode('LittleFS Studio sample\n\nEnable editing to explore the working copy.\n'))
    await candidate.run('import', text.encode('/examples/settings.txt'), text.encode('sample=true\n'))
    await candidate.run('verify')
    const original = await candidate.run('export')
    const hash = await sha256(original)
    await candidate.run('open', original)
    return {
      image: { original, hash, label: 'littlefs-sample.img', kind: 'sample' },
      editable: false, dirty: false, verified: true,
      message: tr('サンプルイメージを読み取り専用で開きました', 'Opened the sample image read-only'),
    }
  })
})
$('cancel-candidate').onclick = () => cancelCandidate?.()

$('open').onchange = () => {
  const file = $('open').files[0]
  $('open').value = ''
  if (file) void task(() => openFile(file))
}
$('edit').onclick = () => task(async () => {
  if (image.legacy) {
    if (await legacyChoice() !== 'migrate') return
    await stage(async candidate => {
      await candidate.run('open', image.original)
      return migrate(candidate, image)
    })
    return
  }
  await run('edit')
  editable = true
  status('作業コピーの編集を開始しました')
})
$('verify').onclick = () => task(async () => {
  verified = false
  await run('verify')
  verified = true
  status(tr('再マウント、ディレクトリ走査、ファイル読み出しを確認しました', 'Verified remount, directory traversal and file reads.'))
})
$('save').onclick = () => task(async () => {
  const bytes = await run('export')
  const originalHash = await sha256(image.original)
  if (originalHash !== image.hash) throw new Error('原本 SHA-256 が一致しません')
  const suffix = image.kind === 'migrated' ? '-migrated.img' : '-working.img'
  download(bytes, image.label.replace(/\.[^.]*$/, '') + suffix)
  status(`${tr('出力', 'Export')} SHA-256 ${await sha256(bytes)}\n${tr('原本', 'Original')} SHA-256 ${originalHash}`)
})
$('discard').onclick = () => task(async () => {
  if (!confirm(tr('作業コピーの変更を破棄しますか？'))) return
  await stage(async candidate => {
    await candidate.run('open', image.base ?? image.original)
    const generated = image.kind === 'new' || image.kind === 'migrated'
    if (generated) await candidate.run('edit')
    return { image, editable: generated, dirty: false, message: generated
      ? '作業コピーを初期状態に戻しました'
      : '読み取り専用の原本に戻りました' }
  })
})

async function modify(op, name, data) {
  await run(op, name, data)
  dirty = true
  verified = false
  clearPreview()
}
async function refresh() {
  tree.clear()
  if (cursor.length) tree.set(key(rootPath), (await run('list', rootPath)).filter(entry => entry.directory))
  for (let depth = 1; depth < cursor.length; depth++) {
    const path = pathOf(cursor.slice(0, depth))
    tree.set(key(path), (await run('list', path)).filter(entry => entry.directory))
  }
  await navigate(cursor)
}

$('mkdir').onclick = () => task(async () => {
  const name = prompt(tr('新しいフォルダー名'))
  if (name === null) return
  await modify('mkdir', joinPath(pathOf(), fileName(name)))
  await refresh()
  status('フォルダーを作成しました')
})
$('remove').onclick = () => task(async () => {
  const entries = selected()
  if (!confirm(tr(`${entries.length} 件を作業コピーから削除しますか？`, `Delete ${entries.length} entries from the working copy?`))) return
  const errors = []
  for (const entry of entries) {
    try { await modify('remove', joinPath(pathOf(), entry.name)) }
    catch (error) { errors.push(`${entry.label} · ${tr(error.message)}`) }
  }
  await refresh()
  status(`${entries.length - errors.length}/${entries.length} ${tr('件削除', 'deleted')}\n${errors.join('\n')}`)
})
$('move').onclick = () => task(async () => {
  const entry = selected()[0]
  const destination = prompt(tr('移動先の絶対パス'), labelPath([...cursor, entry.name]))
  if (destination === null || destination === labelPath([...cursor, entry.name])) return
  if (!destination.startsWith('/')) throw new Error('絶対パスを指定してください')
  const path = pathOf(destination.slice(1).split('/').map(fileName))
  await modify('rename', joinPath(pathOf(), entry.name), path)
  await refresh()
  status('移動・改名しました')
})
$('extract').onclick = () => task(extractSelected)
$('refresh').onclick = () => task(async () => {
  await refresh()
  status('一覧を更新しました')
})

async function importTarget(parent, filename) {
  const entries = await run('list', parent)
  let name = fileName(filename)
  for (;;) {
    const conflict = entries.find(entry => key(entry.name) === key(name))
    if (!conflict) return { operation: 'import', path: joinPath(parent, name) }
    const label = displayName(name)
    const choice = prompt(tr(`${label} は既に存在します。1: 置換 / 2: スキップ / 3: 改名 / 4: 中止`,
      `${label} already exists. 1: Replace / 2: Skip / 3: Rename / 4: Cancel`), '2')
    if ((choice === '1') && !conflict.directory) return { operation: 'replace', path: joinPath(parent, name) }
    if (choice === '2') return { skipped: true }
    if (choice !== '3') return { cancelled: true }
    const replacement = prompt(tr('追加するファイルの新しい名前'), displayName(name))
    if (replacement === null) return { cancelled: true }
    name = fileName(replacement)
  }
}

async function addFiles(files, preserveFolders = false) {
  const errors = []
  let added = 0
  let skipped = 0
  let cancelled = false
  const folders = new Map()
  for (const file of files) {
    try {
      if (file.size > maxImageSize) throw new Error('ファイルサイズ上限を超えています')
      const segments = preserveFolders && file.webkitRelativePath ? file.webkitRelativePath.split('/') : [file.name]
      const filename = segments.pop()
      let parent = pathOf()
      for (const segment of segments) {
        const folder = fileName(segment)
        const child = joinPath(parent, folder)
        const childKey = key(child)
        if (!folders.has(childKey)) {
          const match = (await run('list', parent)).find(entry => key(entry.name) === key(folder))
          if (match && !match.directory) throw new Error('ファイル名とフォルダー名が競合しています')
          if (!match) await modify('mkdir', child)
          folders.set(childKey, child)
        }
        parent = child
      }
      const target = await importTarget(parent, filename)
      if (target.cancelled) {
        cancelled = true
        break
      }
      if (target.skipped) {
        skipped++
        continue
      }
      const buffer = new Uint8Array(await file.arrayBuffer())
      await modify(target.operation, target.path, buffer)
      added++
    } catch (error) {
      errors.push(`${file.name} · ${tr(error.message)}`)
    }
  }
  await refresh()
  const summary = tr(`${added}/${files.length} 件を追加 · スキップ ${skipped} 件${cancelled ? ' · 中止' : ''}`,
    `${added}/${files.length} added · ${skipped} skipped${cancelled ? ' · cancelled' : ''}`)
  status(summary + '\n' + errors.join('\n'))
}
for (const id of ['import', 'directory']) {
  $(id).onchange = () => {
    const files = Array.from($(id).files)
    $(id).value = ''
    if (files.length && editable) void task(() => addFiles(files, id === 'directory'))
  }
}
const imageView = $('image')
imageView.ondragover = event => {
  if (!event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = busy ? 'none' : 'copy'
  if (busy) return
  imageView.dataset.drop = editable && !active.closed ? 'add' : 'open'
  $('drop-hint').textContent = tr(imageView.dataset.drop === 'add' ? 'ここにドロップして追加' : 'ここにドロップして開く')
}
imageView.ondragleave = event => {
  if (!imageView.contains(event.relatedTarget)) imageView.removeAttribute('data-drop')
}
document.addEventListener('dragend', () => imageView.removeAttribute('data-drop'))
imageView.ondrop = event => {
  event.preventDefault()
  imageView.removeAttribute('data-drop')
  const files = Array.from(event.dataTransfer.files)
  if (!files.length) return
  void task(() => editable && !active.closed ? addFiles(files) : openFile(files[0]))
}

for (const board of referenceBoards) $('board').add(new Option(board.name, board.id))
for (const layout of ['core-256k', 'core-512k']) {
  $('partition').add(new Option(`LittleDOrS ${layout}`, layout))
}
const board = () => referenceBoards.find(item => item.id === $('board').value)
const deviceStatus = message => { $('device-status').textContent = tr(message) }

function deviceControls() {
  $('board').disabled = Boolean(deviceSession || deviceAbort)
  $('choose').disabled = Boolean(deviceSession || deviceAbort)
  $('backup').disabled = !deviceSession || Boolean(deviceAbort)
  $('cancel').disabled = !(deviceSession || deviceAbort)
  $('partition').disabled = !deviceBackup
  $('partition-open').disabled = !deviceBackup || !$('partition').value
}
$('partition').onchange = deviceControls

$('allowed').onclick = async () => {
  try {
    const devices = await permittedPicos()
    deviceStatus(devices.length ? devices.map(item => item.productName || 'BOOTSEL').join('、') : '許可済みの BOOTSEL デバイスはありません')
  } catch (error) {
    deviceStatus(error.message)
  }
}
$('choose').onclick = async () => {
  if (!board()) {
    deviceStatus('搭載モジュールを指定してください')
    return
  }
  deviceAbort = new AbortController()
  const { signal } = deviceAbort
  deviceControls()
  try {
    const device = await choosePico()
    signal.throwIfAborted()
    deviceSession = await PicoPicobootBackend.open(device, board().id, { signal })
    deviceBackup = undefined
    const session = deviceSession
    session.closed.addEventListener('abort', () => {
      if (deviceSession === session) void disconnect(session.closed.reason.message, true)
    }, { once: true })
    deviceStatus(`${session.chip} · ${tr('読み取り専用', 'Read-only')} · ${tr('プロファイル容量', 'Profile capacity')} ${session.capacity.toLocaleString()} bytes`)
  } catch (error) {
    deviceStatus(error.message)
  } finally {
    deviceAbort = undefined
    deviceControls()
  }
}
async function disconnect(message, keepBackup = false) {
  deviceAbort?.abort()
  const session = deviceSession
  deviceSession = undefined
  if (!keepBackup) {
    deviceBackup = undefined
    $('partition').value = ''
  }
  deviceControls()
  await session?.close()
  deviceStatus(message)
}
$('cancel').onclick = () => { void disconnect('セッションを終了しました', true) }
$('backup').onclick = async () => {
  const session = deviceSession
  const profile = board()
  deviceAbort = new AbortController()
  const { signal } = deviceAbort
  deviceControls()
  deviceBackup = undefined
  try {
    const result = await flashBackup(session, {
      signal,
      progress: (done, total) => deviceStatus(`${tr('バックアップ', 'Backing up')} ${Math.floor(100 * done / total)}%`),
    })
    signal.throwIfAborted()
    deviceBackup = { ...result, board: profile }
    download(result.bytes, `${session.chip}-flash-backup.bin`)
    deviceStatus(`${tr('取得', 'Read')} ${result.bytes.length.toLocaleString()} bytes · SHA-256 ${result.hash}`)
  } catch (error) {
    await disconnect(error.message)
  } finally {
    deviceAbort = undefined
    deviceControls()
  }
}
$('partition-open').onclick = () => task(async () => {
  const layout = $('partition').value
  const profile = littleDOrSProfile(deviceBackup.board, layout)
  const bytes = workingCopy(profile, 'littlefs', deviceBackup)
  await switchImage(bytes, `${deviceBackup.board.chip}-${layout}.img`, 'usb-backup')
})

$('preview').onclick = () => task(async () => {
  if (image.legacy || ['new', 'migrated'].includes(image.kind)) throw new Error('このイメージは別名保存で出力してください')
  const { offset, length } = simulationProfile.partitions[0]
  if (image.original.length !== length) throw new Error('128 KiB の LittleFS イメージを開いてください')
  const edited = await run('export')
  const diff = blockDiff(image.original, edited, offset)
  const flash = new Uint8Array(simulationProfile.capacity).fill(255)
  flash.set(image.original, offset)
  const backup = await flashBackup(new VirtualNorBackend(flash))
  preview = { backup, edited }
  $('diff').textContent = diff.length ? diff.map(block => `0x${block.offset.toString(16)} · ${block.length} bytes`).join('\n') : tr('変更ブロックはありません')
})
$('simulate').onclick = () => task(async () => {
  const { backup, edited } = preview
  const diff = await simulateWrite({
    nor: new VirtualNorBackend(backup.bytes),
    profile: simulationProfile,
    partitionId: 'littlefs',
    backup,
    edited,
    remount: bytes => run('inspect', bytes),
  })
  status(tr(`${diff.length} ブロック · Readback Verify と LittleFS 再マウントに成功しました`,
    `${diff.length} blocks · Readback and LittleFS remount verified`))
})

update()
deviceControls()
document.addEventListener('studio-language', () => { closeContext(); renderRows(); update(); status(lastStatus) })
