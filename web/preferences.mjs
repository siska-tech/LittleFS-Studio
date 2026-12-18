// Translate the static interface once it has been parsed. Filenames remain literal.
const translations = new Map(Object.entries({
  '作業領域': 'Workspace',
  'イメージ': 'Image', 'USB デバイス': 'USB maintenance', 'ライブ接続': 'Live',
  'イメージ / Image': 'Image', 'USB保守 / BOOTSEL': 'USB Maintenance / BOOTSEL',
  'ライブ接続 / Live': 'USBFILE Live', '表示': 'Appearance', '言語': 'Language',
  'テーマ': 'Theme', 'システム': 'System', 'ライト': 'Light', 'ダーク': 'Dark',
  'ヘルプ': 'Help', 'ヘルプを閉じる': 'Close help',
  'イメージを開く': 'Open image', '新規イメージ': 'New image',
  'サンプルを開く': 'Open sample', '編集開始': 'Start editing', 'コピー移行': 'Migrate copy',
  '別名保存': 'Save as', '検証': 'Verify', '変更を破棄': 'Discard changes',
  '処理をキャンセル': 'Cancel operation',
  'LittleFS イメージを開くか、ここにドロップしてください。': 'Open a LittleFS image or drop it here.',
  '指定した容量の空の LittleFS v2.1 イメージを初期化します。': 'Create an empty LittleFS v2.1 image at the selected capacity.',
  '容量': 'Capacity', 'カスタム': 'Custom', 'カスタム容量 (KiB)': 'Custom capacity (KiB)',
  'キャンセル': 'Cancel', '初期化して作成': 'Format and create',
  '旧形式の LittleFS イメージ': 'Legacy LittleFS image',
  'このイメージは旧形式のメタデータ構造を含むため、安全な直接編集ができません。原本を保持したまま、編集可能な新しいイメージに変換できます。': 'This image contains legacy metadata that prevents direct editing. You can create an editable copy while retaining the original.',
  '移行の制約': 'Migration limits',
  'メタデータペアは最大96組、深さはルートを除いて16階層、絶対パスは最大1,024バイトです。移行先は原本と同じ容量です。空き容量不足、未対応タグ（拡張属性など）、復旧が必要な状態では移行できません。': 'Migration supports up to 96 metadata pairs, 16 levels below root, and 1,024-byte absolute paths. The copy has the original capacity. Insufficient space, unsupported tags, or pending recovery prevent migration.',
  '読み取り専用で開く': 'Open read-only', '編集可能なコピーを作成': 'Create editable copy',
  'フォルダー': 'Folder', 'ファイル': 'File', 'ファイル追加': 'Add files', 'フォルダー追加': 'Add folder',
  '新規フォルダー': 'New folder', '抽出': 'Extract', 'ファイルを検査': 'Inspect file', '更新': 'Refresh',
  '移動・改名': 'Move / rename', '削除': 'Delete', '名前で絞り込み': 'Filter by name',
  '現在のフォルダーを検索': 'Filter current folder', '現在のパス': 'Current path',
  '表示中のファイルを選択': 'Select visible entries', '名前': 'Name', '種類': 'Type', 'サイズ': 'Size', '選択': 'Select',
  'ここにドロップして開く': 'Drop here to open', 'ここにドロップして追加': 'Drop here to add',
  '総容量': 'Capacity', '使用量': 'Used', '空き容量': 'Free', '不明': 'Unknown',
  'BOOTSEL 読み取り専用 PoC': 'BOOTSEL read-only experiment',
  '搭載モジュール': 'Installed module', '選択してください': 'Select', 'USB デバイスを選択': 'Choose USB device',
  '許可済みデバイスを確認': 'List permitted devices', 'Flash バックアップ': 'Back up flash', '中止・切断': 'Cancel / disconnect',
  'LittleFS パーティション': 'LittleFS partition', '作業イメージとして開く': 'Open as working image',
  'BOOTSEL に入った Pico を接続し、搭載モジュールを指定してください。': 'Attach a Pico in BOOTSEL and select its module.',
  '仮想 Flash 書込み': 'Virtual flash simulation',
  'イメージ画面で開いた 128 KiB の LittleFS 原本と作業コピーを使用します。': 'Uses the original and working copy of a 128 KiB image.',
  '変更ブロックを表示': 'Show changed blocks', '消去・書込みと検証をシミュレート': 'Simulate erase, write and verify',
  '機器に接続する手順': 'Connect a device', 'ファイル用 CDC を選択': 'Choose file CDC', '切断': 'Disconnect',
  '選択した COM はファイル用 CDC と確認しました': 'I verified that this COM port is the file CDC',
  'HELLO を送信して接続': 'Send HELLO and connect', '機器': 'Device', 'ファームウェア': 'Firmware',
  'プロトコル': 'Protocol', 'モード': 'Mode', '転送をキャンセル': 'Cancel transfer', '転送進捗': 'Transfer progress',
  'ボリューム': 'Volumes', 'ダウンロード': 'Download', '詳細': 'Details', 'ファイル送信': 'Upload files', '改名': 'Rename',
  'ライブ接続のフォルダーを検索': 'Filter live folder', 'ライブ接続のパス': 'Live path', '未接続': 'Disconnected',
  '改行を統一': 'Normalize line endings', '作業コピーに適用': 'Apply to working copy',
  'HEX 表示（読み取り専用）': 'HEX viewer (read-only)', '前へ': 'Previous', '次へ': 'Next', '閉じる': 'Close',
  '画像の編集': 'Edit an image',
  '原本は読み取り専用で開きます。編集開始後は作業コピーが変更され、別名保存で出力できます。': 'Images open read-only. Editing changes the working copy, which you can export with Save as.',
  'サンプルはブラウザ内で生成します。ファイルは端末内で処理します。': 'The sample is generated in the browser. File processing stays on your device.',
  '実機資格は保留中です。USB 保守は読み取り専用の実験機能です。': 'Hardware qualification is pending. USB maintenance is an experimental read-only feature.',
  'Experimental / HW-PENDING · 実機は読み取り専用。RWはMockのみ。': 'Experimental / HW-PENDING · Physical devices are read-only. RW is available in Mock only.',
  '処理をキャンセルしました': 'Operation cancelled.',
  '新規イメージを初期化しています': 'Formatting a new image…',
  '別のイメージにコピーし、各ファイルの SHA-256 を照合しています': 'Copying into a separate image and checking each file’s SHA-256…',
  '原本 SHA-256 が一致しません': 'The original SHA-256 does not match.',
  '移行先の容量が一致しません': 'The migration target capacity does not match.',
  '16 MiB 以下の LittleFS イメージを選択してください': 'Select a LittleFS image no larger than 16 MiB.',
  '抽出先でファイル名が重複します': 'Duplicate filename in the extraction destination.',
  '抽出項目数の上限です': 'The extraction item limit was reached.',
  '抽出サイズの上限です': 'The extraction size limit was reached.',
  '容量は 128〜16,384 KiB の範囲で、4 KiB の倍数を指定してください。': 'Choose a multiple of 4 KiB from 128 to 16,384 KiB.',
  '初期化後の容量が一致しません': 'The formatted capacity does not match.',
  '絶対パスを指定してください': 'Enter an absolute path.',
  'ファイルサイズ上限を超えています': 'The file exceeds the size limit.',
  'ファイル名とフォルダー名が競合しています': 'A file and a folder have the same name.',
  'このイメージは別名保存で出力してください': 'Use Save as to export this image.',
  '128 KiB の LittleFS イメージを開いてください': 'Open a 128 KiB LittleFS image.',
  'WebUSB には HTTPS または localhost と対応ブラウザが必要です': 'WebUSB requires HTTPS or localhost and a supported browser.',
  'PICOBOOT インターフェースを一意に特定できません': 'Could not identify a unique PICOBOOT interface.',
  'WebUSB 操作がタイムアウトしました': 'The WebUSB operation timed out.',
  'PICOBOOT が切断されました': 'PICOBOOT disconnected.',
  '既存のデバイス接続を閉じてください': 'Close the existing device connection.',
  '搭載モジュールと一致する Board Profile を選択してください': 'Select the Board Profile that matches the installed module.',
  'バックアップが短すぎます': 'The backup is shorter than expected.',
  'LittleFS が保護領域と重複しています': 'LittleFS overlaps a protected region.',
  'LittleFS の境界が消去ブロックに揃っていません': 'The LittleFS boundary is not aligned to an erase block.',
  'テキストに保存できない制御文字があります': 'The text contains unsupported control characters.',
  'UTF-8 またはテキスト編集の容量上限を確認してください': 'Check UTF-8 encoding and the text editor size limit.',
  '作業コピーの編集を開始しました': 'Working copy is ready for editing.',
  'テキストを作業コピーに適用しました。別名保存で出力できます。': 'Text applied. Use Save as to export the working copy.',
  '作業コピーを初期状態に戻しました': 'The working copy was reset.',
  '読み取り専用の原本に戻りました': 'Returned to the read-only original.',
  'フォルダーを作成しました': 'Folder created.',
  '移動・改名しました': 'Entry moved or renamed.',
  '一覧を更新しました': 'File list refreshed.',
  '許可済みの BOOTSEL デバイスはありません': 'No permitted BOOTSEL devices.',
  '搭載モジュールを指定してください': 'Select the installed module.',
  'セッションを終了しました': 'Session closed.',
  '変更ブロックはありません': 'No blocks changed.',
  '新しいフォルダー名': 'New folder name',
  '移動先の絶対パス': 'Absolute destination path',
  '追加するファイルの新しい名前': 'New name for the uploaded file',
  '作業コピーの変更を破棄しますか？': 'Discard changes to the working copy?',
  '未適用のテキスト編集を破棄しますか？': 'Discard unapplied text changes?',
  '空のファイル': 'Empty file',
  '未適用の編集あり': 'Unapplied edits',
  '混在する改行を統一する形式を選択してください': 'Choose a line ending to normalize the mixed line endings.',
  'BOMあり': 'BOM present', '混在改行': 'Mixed line endings', '改行': 'Line endings', 'なし': 'None',
  'PicoCalc または KAGURA-HD Host を通常起動します。BOOTSEL 操作は不要です。': 'Start PicoCalc or KAGURA-HD Host normally. BOOTSEL is unnecessary.',
  '搭載 Pico／Pico 2 の USB Device をデータ用ケーブルで PC に接続します。': 'Connect the installed Pico or Pico 2 USB device with a data cable.',
  '端末画面側の Shell で': 'On the device Shell, run',
  'を実行します。許可は1接続のみで、開始猶予は60秒です。': '. The one-use grant lasts 60 seconds before connection.',
  'デバイスマネージャーでファイル用 CDC の COM 番号を確認し、下のボタンから選びます。Shell 用 CDC は IF0/1 です。ファイル用 CDC は MSC なしで IF2/3、MSC ありで IF3/4 です。': 'In Device Manager, identify the file CDC COM port. Shell CDC uses IF0/1. File CDC uses IF2/3 without MSC and IF3/4 with MSC.',
  'ファイル用 CDC を確認して接続すると、Studio が HELLO と能力交渉を実行します。': 'Confirm the file CDC and connect to negotiate capabilities with HELLO.',
  'ボリュームとファイル一覧が表示されます。': 'Volumes and files appear after negotiation.',
}))

const root = document.documentElement
const language = document.getElementById('studio-language')
const theme = document.getElementById('studio-theme')
function preference(key) {
  try { return localStorage.getItem('littlefs-studio-' + key) } catch { return null }
}
function store(key, value) {
  try { localStorage.setItem('littlefs-studio-' + key, value) } catch { /* Preferences are optional. */ }
}
const staticText = []
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
for (let text = walker.nextNode(); text; text = walker.nextNode()) {
  const key = text.data.trim()
  if (translations.has(key)) staticText.push({ text, value: text.data, key })
}
const staticAttrs = []
for (const element of document.querySelectorAll('[aria-label], [placeholder]')) {
  for (const attribute of ['aria-label', 'placeholder']) {
    const key = element.getAttribute(attribute)
    if (translations.has(key)) staticAttrs.push({ element, attribute, key })
  }
}
export const tr = (ja, en = translations.get(ja) ?? ja) => root.lang === 'en' ? en : ja
function applyLanguage(value) {
  root.lang = value === 'en' ? 'en' : 'ja'
  language.value = root.lang
  for (const { text, value: raw, key } of staticText) text.data = raw.replace(key, tr(key))
  for (const { element, attribute, key } of staticAttrs) element.setAttribute(attribute, tr(key))
}
function applyTheme(value) {
  root.dataset.theme = ['light', 'dark'].includes(value) ? value : 'system'
  theme.value = root.dataset.theme
}
applyLanguage(preference('language') ?? root.lang)
applyTheme(preference('theme'))
language.onchange = () => {
  applyLanguage(language.value)
  store('language', language.value)
  document.dispatchEvent(new Event('studio-language'))
}
theme.onchange = () => {
  applyTheme(theme.value)
  store('theme', theme.value)
}
const help = document.getElementById('studio-help')
document.getElementById('help-open').onclick = () => help.showModal()
