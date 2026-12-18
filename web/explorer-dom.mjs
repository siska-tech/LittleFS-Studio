export const node = (tag, label) => Object.assign(document.createElement(tag), { textContent: label })
export const action = (label, onClick) => Object.assign(node('button', label), { type: 'button', onclick: onClick })

export function sortEntries(entries) {
  return entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.label.localeCompare(b.label))
}

export function renderEntries(table, rows, { query, key, selections, select, open, context, busy = false }) {
  const visible = document.createDocumentFragment()
  for (const entry of rows) {
    if (!entry.label.toLocaleLowerCase().includes(query)) continue
    const id = key(entry)
    const row = node('tr', '')
    const check = Object.assign(document.createElement('input'), {
      type: 'checkbox', checked: selections.has(id), disabled: busy,
    })
    check.setAttribute('aria-label', entry.label)
    check.onchange = () => select(id, check.checked)
    const checkCell = node('td', '')
    checkCell.append(check)
    const nameCell = node('td', '')
    const button = action(entry.label, () => open(entry))
    const icon = node('span', '')
    icon.className = 'entry-icon ' + (entry.directory ? 'entry-folder' : 'entry-file')
    icon.setAttribute('aria-hidden', 'true')
    button.prepend(icon)
    button.disabled = busy
    if (context) {
      row.oncontextmenu = event => {
        event.preventDefault()
        context(event, entry, button)
      }
      button.onkeydown = event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault()
          context(event, entry, button)
        }
      }
    }
    nameCell.append(button)
    row.append(checkCell, nameCell, node('td', entry.directory ? tr('フォルダー') : tr('ファイル')),
      node('td', entry.directory ? '—' : entry.size.toLocaleString()))
    visible.append(row)
  }
  table.replaceChildren(visible)
}

export function download(bytes, name) {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export function safeFileName(entry) {
  const name = entry.label.replaceAll(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '')
  if (!name) return '_'
  return /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name) ? '_' + name : name
}
import { tr } from './preferences.mjs'
