import { sha256 } from './device.mjs'
import { crc32, decodeText, encodeText, hexPage } from './file-inspect.mjs'
import { tr } from './preferences.mjs'

const $ = id => document.getElementById('file-' + id)
const dialog = $('dialog')
let current

function closeAllowed(event) {
  if ($('close').disabled) { event.preventDefault(); return }
  if (current?.original && $('text').value !== current.original.text &&
      !confirm(tr('未適用のテキスト編集を破棄しますか？'))) event.preventDefault()
}
dialog.addEventListener('cancel', closeAllowed)
$('close').onclick = () => {
  const event = new Event('cancel', { cancelable: true })
  if (dialog.dispatchEvent(event)) dialog.close()
}
dialog.addEventListener('close', () => {
  current = undefined
  $('text').value = ''
  $('hex').textContent = ''
  $('module-result').textContent = ''
})

function drawHex() {
  const { bytes, page } = current
  const pages = Math.max(1, Math.ceil(bytes.length / 256))
  $('hex').textContent = hexPage(bytes, page) || tr('空のファイル')
  $('page').textContent = (page + 1) + ' / ' + pages
  $('prev').disabled = page === 0
  $('next').disabled = page + 1 >= pages
}
$('prev').onclick = () => { current.page--; drawHex() }
$('next').onclick = () => { current.page++; drawHex() }
$('text').oninput = () => {
  const dirty = $('text').value !== current.original.text
  $('dirty').textContent = dirty ? tr('未適用の編集あり') : ''
  $('apply').disabled = !dirty || !current.save
  $('ending').hidden = !dirty || current.original.endings.length < 2
}
$('apply').onclick = async () => {
  const item = current
  try {
    const ending = $('eol').value
    if (item.original.endings.length > 1 && !ending) throw new Error(tr('混在する改行を統一する形式を選択してください'))
    const next = encodeText(item.original, $('text').value, ending || undefined)
    if (!next) return
    $('apply').disabled = $('close').disabled = true
    $('text').readOnly = true
    await item.save(next)
    if (current === item) dialog.close()
  } catch (error) {
    $('dirty').textContent = tr(error.message)
  } finally {
    $('close').disabled = false
    if (dialog.open && current === item) {
      $('apply').disabled = false
      $('text').readOnly = false
    }
  }
}
$('module').onclick = async () => {
  const item = current
  const { describeModule } = await import('./module-inspect.mjs')
  if (current !== item) return
  try {
    $('module-result').textContent = describeModule(item.bytes)
  } catch (error) {
    $('module-result').textContent = error.message
  }
}

export async function showFile(entry, bytes, save) {
  const original = decodeText(bytes)
  $('title').textContent = entry.label
  $('facts').textContent = bytes.length.toLocaleString() + ' B · CRC-32 ' +
    crc32(bytes).toString(16).padStart(8, '0') + ' · SHA-256 ' + await sha256(bytes)
  current = { bytes, save, original, page: 0 }
  $('text-tools').hidden = !original
  $('text').value = original?.text ?? ''
  $('text').readOnly = !save
  $('text-info').textContent = original ? 'UTF-8 · ' + (original.bom ? tr('BOMあり') + ' · ' : '') +
    (original.endings.length > 1 ? tr('混在改行') : tr('改行') + ' ' + ({ '\n': 'LF', '\r\n': 'CRLF', '\r': 'CR' }[original.endings[0]] ?? tr('なし'))) : ''
  $('dirty').textContent = ''
  $('apply').hidden = !save
  $('apply').disabled = true
  $('ending').hidden = true
  $('eol').value = ''
  $('module').hidden = !/\.(xap|xsv)$/i.test(entry.label)
  $('module-result').textContent = ''
  $('hex-section').open = !original
  drawHex()
  dialog.showModal()
}
