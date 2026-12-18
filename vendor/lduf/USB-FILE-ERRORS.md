<!--
SPDX-FileCopyrightText: 2026 Siska Tech
SPDX-License-Identifier: BSD-3-Clause
-->

# USBFILE エラー

wire status は u16 little-endian。正常時は 0。失敗時の payload は空。端末や Studio は以下の名前から表示文言を決める。

| 値 | 名前 | 意味・復旧 |
| ---: | --- | --- |
| 0 | OK | 成功 |
| 1 | INVALID | payload、パス、予約フィールド、型が不正。要求ヘッダが不正なら接続を閉じる |
| 2 | VERSION | version 不一致。対応クライアントで新規接続 |
| 3 | CRC | フレーム破損。ポートを閉じて再接続 |
| 4 | STALE_SESSION | 未交渉または旧世代。新しいローカル許可と HELLO が必要 |
| 5 | SEQUENCE | Request ID の欠番、旧 ID、直近 ID の再利用。ポートを閉じる |
| 6 | READ_ONLY | ボリュームまたは運用モードの書込み不可 |
| 7 | NOT_FOUND | ファイル／ディレクトリ、ボリュームが存在しない |
| 8 | STALE_HANDLE | ハンドルが解放済み、メディアが離脱、セッションから参照不可 |
| 9 | BUSY | リソース枠、並行処理、使用中ファイル、調停競合 |
| 10 | IO | VFS またはデバイス障害。利用中データと媒体状態を確認 |
| 11 | UNSUPPORTED | 操作未対応 |
| 12 | NO_SPACE | 書込み用空き容量なし |
| 13 | TOO_LARGE | プロトコル上限超過 |
| 14 | EXISTS | 宛先が既に存在 |
| 15 | NOT_EMPTY | ディレクトリ削除の前提違反 |
| 16 | VERIFY_FAILED | 宣言したファイル長、CRC の不一致 |
| 17 | DENIED | ローカル許可／名前空間の条件違反 |

機器側の Disabled、切断、タイムアウト、magic 不一致や過大フレームは応答なしで終了する場合がある。ブラウザ許可、COM ポートの排他、DTR、ポート選択、アプリの timeout は transport のエラーとして表示する。Studio 自身が受信側の書込みに失敗した時は CANCEL を送れる場合に送信し、未検証のダウンロードを破棄する。
