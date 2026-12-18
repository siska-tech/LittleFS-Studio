import { STATUS } from './lduf-protocol.mjs'

export const reconnectHint = '端末で USBFILE RO を再実行し、ファイル用 CDC を選び直してください。'

const recovery = new Map([
  [STATUS.INVALID, 'パスまたは応答形式が無効です。入力と機器の対応版を確認してください。'],
  [STATUS.VERSION, '対応する LDUF v1 ファームウェアを確認してください。'],
  [STATUS.CRC, 'フレームの CRC-32 が一致しません。'],
  [STATUS.STALE_SESSION, '許可または接続世代が失効しました。'],
  [STATUS.SEQUENCE, '要求 ID の順序を確認できません。'],
  [STATUS.READ_ONLY, '読み取り専用の領域です。'],
  [STATUS.NOT_FOUND, 'ファイルまたはボリュームが見つかりません。一覧を更新してください。'],
  [STATUS.STALE_HANDLE, 'ファイルハンドルが失効しました。媒体を確認し、一覧から開き直してください。'],
  [STATUS.BUSY, '機器またはリソースは使用中です。端末で USBFILE STATUS を確認し、競合が解消してから再接続してください。'],
  [STATUS.IO, '端末の媒体またはファイル処理で I/O エラーが発生しました。'],
  [STATUS.UNSUPPORTED, '機器のモード、機能、転送上限にこの操作は対応していません。'],
  [STATUS.NO_SPACE, '保存先の空き容量が不足しています。'],
  [STATUS.TOO_LARGE, 'パス長またはファイルサイズが交渉済み上限を超えています。'],
  [STATUS.EXISTS, '同じ名前が既に存在します。別の名前を選んでください。'],
  [STATUS.NOT_EMPTY, '空のフォルダーだけ削除できます。'],
  [STATUS.VERIFY_FAILED, 'ファイルサイズまたは CRC-32 の照合に失敗しました。'],
  [STATUS.DENIED, '許可期限（60 秒）または対象領域のアクセス条件を確認してください。'],
])

export function liveError(error, phase, closed = false) {
  if (error?.name === 'AbortError') return '操作をキャンセルしました。'
  if (error?.name === 'NotFoundError' && phase === 'chooser') return 'ポート選択をキャンセルしました。'
  if (['NotAllowedError', 'SecurityError'].includes(error?.name)) {
    return 'ブラウザが Web Serial の権限を拒否しました。サイトの権限、HTTPS、管理ポリシーを確認してください。'
  }
  let message
  if (recovery.has(error?.status)) message = error.message + ' · ' + recovery.get(error.status)
  else if (String(error?.message).includes('timed out')) {
    message = phase === 'connect'
      ? 'CDC を開きましたが、サービスから応答がありません。許可期限切れ、停止中、BUSY、ロード失敗は端末の USBFILE STATUS で確認してください。'
      : '応答がタイムアウトしました。15 秒の無通信期限、DTR、USB reset を確認してください。'
  } else if (phase === 'connect' && ['NetworkError', 'InvalidStateError'].includes(error?.name)) {
    message = 'ファイル用 CDC を開けません。USB デバイスの接続、別アプリとのポート競合、ドライバを確認してください。'
  } else if (error?.name === 'NetworkError' || String(error?.message).includes('disconnected')) {
    message = '通信が切断されました。抜線、DTR 切断、USB reset を確認してください。'
  } else message = error?.message ?? '通信中にエラーが発生しました。'
  return closed ? message + ' ' + reconnectHint : message
}
