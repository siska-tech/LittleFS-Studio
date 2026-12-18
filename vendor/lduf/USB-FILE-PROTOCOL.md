<!--
SPDX-FileCopyrightText: 2026 Siska Tech
SPDX-License-Identifier: BSD-3-Clause
-->

# LittleDOʳS USB File Protocol (LDUF) v1

ファイル転送用 CDC ACM のバイト列に適用する。既存フォントの `LDFP` v1 と区別するため wire magic は `LDUF`。Module ABI は既存の 1.0。多バイト数値はすべて unsigned little-endian。文字列は BOM の自動除去を含め、UTF-8 のバイト列をそのまま扱う。

## フレーム

| Offset | 幅 (B) | 内容 |
| ---: | ---: | --- |
| 0 | 4 | ASCII `LDUF`（`4c 44 55 46`） |
| 4 | 1 | ヘッダの wire version。v1 は 1 |
| 5 | 1 | 操作番号。応答は要求と同じ番号に `0x80` を OR |
| 6 | 2 | [Status](USB-FILE-ERRORS.md)。要求では 0 |
| 8 | 4 | Core のセッション世代。最初の HELLO 要求は 0 |
| 12 | 4 | Request ID。1 から開始し、次の新規要求ごとに 1 加算 |
| 16 | 2 | Payload 長。0–524 |
| 18 | 2 | 予約領域。0 |
| 20 | N | Payload |
| 20 + N | 4 | Header と Payload の CRC-32/ISO-HDLC |

CRC は初期値 `0xffffffff`、反転多項式 `0xedb88320`、最終 XOR `0xffffffff`。照合値 `123456789 → cbf43926`。最大フレームは 548 B。USB Full Speed Bulk の MPS は 64 B。USB packet、Web Serial Streams chunk と LDUF frame の区切りは独立する。受信者は見出しを先に読み、長さ上限を確認してからフレーム終端まで組み立てる。送信者は Bulk の末尾が 64 B ちょうどなら必要に応じ ZLP を付ける。空 packet にプロトコル上の意味はない。

## セッション

1. 現行機では画面側で `USBFILE RO` を実行し、60 秒以内にファイルポートの DTR を上げる。一回限りの許可を消費する。Bench VID/PID は `c0de:caff`。既存コンソールは IF0/1、ファイルは MSC なしで IF2/3、MSC ありで IF3/4。
2. HELLO の payload は `[最小対応 version, 最大対応 version]`。v1 クライアントは `01 01` を送る。成功の payload は `01`。以降は応答の非ゼロ世代を要求に設定する。世代は機器の稼働中、許可の更新ごとに増加する。物理切断、USB reset、DTR down、再起動をまたいだ継続はできない。
3. 一度に一要求のみを送信し、ID と opcode、世代、CRC を検証してから次を送る。直近の完了要求の真正なバイト列を同じ ID で再送すると応答を再取得できる。機器は世代・ID・長さ・CRC で照合し、操作を再実行しない。旧 ID や欠番はセッションを終了する。reference client は自動再送せず、途切れた接続を破棄する。将来の書込み応答が失われた場合は、新規セッションで内容を調べて確定する。
4. CRC、version、世代、順序のエラーは応答可能なら error frame を返して終了する。magic 不一致、過大な長さやフレーム末尾への別データ混入では応答なしで終了する。デバイスの完了フレーム間期限は 15 秒。部分フレームは期限を延ばさない。USB IN packet 待ちは 2 秒、ホストの既定応答期限は 5 秒。バッファを無制限に増やさない。
5. CANCEL は直前の要求が完了したあとに転送ハンドルを放棄する。同期 VFS 呼出しの途中での割込みは行わない。応答を待てない場合はポートを閉じる。DISCONNECT は最終要求。応答を受信後、DTR を下げてポートを閉じる。再接続は新規許可と HELLO から始める。

## 操作

`path` は先頭が `/` の UTF-8（最大 255 B）。空要素、`.`、`..`、コントロール文字、`:`、バックスラッシュを拒否する。`/` は単独で指定できる。各 path は VFS 名前空間で解決する。`/sd` と `/ram` のボリュームはマウントされている場合に限り列挙する。リストの ordinal は同じディレクトリの一回の列挙に使う。並行変更があれば最初から再取得する。

`token` は 8 B の opaque handle。現行セッションの 1 handle に限り有効。 `metadata` は `[kind:u8, flags:u8, size:u32]`。kind は 1 が file、2 が directory。flags の bit 0 は RO。以下の payload は連結順。失敗の payload は空。

| ID | 操作 | 要求 payload | 成功 payload |
| ---: | --- | --- | --- |
| 1 | HELLO | `min:u8, max:u8` | `selected:u8` |
| 2 | GET_CAPABILITIES | 空 | `mode:u8, operations:u32, chunk:u16, pathLimit:u16, fileLimit:u32` |
| 3 | GET_DEVICE_INFO | 空 | `board:u8, transport:u8` |
| 4 | LIST_VOLUMES | 空 | `volumeMask:u8` |
| 5 | LIST_DIR | `ordinal:u32, path` | `metadata, UTF-8 name`。末尾は空。ordinal の上限 65535 |
| 6 | STAT | `path` | `metadata` |
| 7 | OPEN_READ | `path` | `token, size:u32` |
| 8 | READ | `token, requested:u16` | 0–requested B。0 は EOF、短い非ゼロ応答のあとは読み続けられる |
| 9 | CLOSE | `token` | 読み出したバイト列の `crc32:u32` |
| 10 | BEGIN_WRITE | `expectedSize:u32, path` | `token` |
| 11 | WRITE_CHUNK | `token, absoluteOffset:u32, bytes` | 空 |
| 12 | COMMIT_WRITE | `token, expectedCRC32:u32` | 検証した `crc32:u32` |
| 13 | ABORT_WRITE | `token` | 空 |
| 14 | MKDIR | `path` | 空 |
| 15 | REMOVE | `path` | 空。ディレクトリは空の場合のみ |
| 16 | RENAME | `oldLength:u16, oldPath, newPath` | 空 |
| 17 | GET_SPACE | `volumeId:u8` | `validity:u8, total:u32, free:u32`。bit 0 は total、bit 1 は free |
| 18 | CANCEL | 空 | 空 |
| 19 | DISCONNECT | 空 | 空 |

`mode` は 0 Disabled、1 Read Only、2 Read / Write、3 Maintenance。Disabled ではセッションを開始しない。v1 の Maintenance は通常のファイル書込みを許可しない。 `operations` は操作番号 − 1 が bit 位置。機器側 RO は `0x000701ff`。書込み系の番号 10–16 は RO ファームウェアで status 6。

`board` は 1 PicoCalc RP2040、2 PicoCalc RP2350、3 KAGURA-HD Host RP2040、4 KAGURA-HD Host RP2350。0 は Mock/不明。`transport` は 0 Mock、1 CDC ACM。ボリューム ID と mask bit の値は 1 LittleFS、2 FATFS、4 RAMFS。未マウントのボリュームの GET_SPACE は NOT_FOUND。LittleFS total はフォーマット領域の容量で、現在の firmware では free は unknown。

ファイル上限は 16 MiB、I/O 上限は 512 B。WRITE_CHUNK は 1–512 B とし、既に受け付けた長さと一致する絶対オフセットに連続で送る。COMMIT は宣言長と CRC が一致した場合にのみ新規ファイルを公開する。RENAME と COMMIT の既存宛先は EXISTS。現在この書込み契約を実行できる相手は Mock。将来の対応条件は [安全設計](USB-FILE-SECURITY.md) を参照。

## 相互運用

[golden.hex](./golden.hex) の各行は名前と完全な frame の hex。Golden の応答例は世代 `0x12345678` を使用する。Rust の parser 試験と TypeScript の codec 試験が同じ fixture を参照する。
