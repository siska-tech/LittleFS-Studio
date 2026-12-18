<!--
SPDX-FileCopyrightText: 2026 Siska Tech
SPDX-License-Identifier: BSD-3-Clause
-->

# USBFILE のアクセスとファイル保護

opt-in の Core feature と起動媒体の `/sys/usbfile.xsv` が揃う構成でファイル CDC を列挙する。既定のセッション状態は Disabled。PicoCalc または KAGURA-HD Host の画面側 Shell で `USBFILE RO` を実行すると、次の一接続に最大 60 秒の開始猶予を与える。`USBFILE OFF` は未使用の許可と使用中の世代を失効させる。CDC、Shell スクリプト、ブラウザからこの許可を操作する経路はない。プライマリ CDC がローカル Shell を使用中なら、既存の入力経路を解放してから端末上で操作する。

USB Controller は列挙世代、DTR、IN/OUT の期限、packet backpressure、端点と mailbox を管理する。USBFILE はメディアをマウントせず VFS ABI へ要求する。Core はこのサービスからの VFS 操作を OPEN／READ／CLOSE／STAT／READDIR に絞る。セッション終了後は、Capsule の応答にかかわらず同一 VFS owner のハンドルを回収する。実行中ファイル、システムファイル、マッピング済み extent は USBFILE から変更する経路がない。CRC は回線誤り検出と内容照合に使う。物理接続と端末側操作がアクセス境界になる。RO 許可は公開された全 VFS 内容を読めるため、端末を信頼できる PC に接続して使用する。TCP、Wi-Fi、BLE に中継する機能はない。

| モード | 機器 | Mock |
| --- | --- | --- |
| Disabled | 起動初期値。接続を許可しない | 起動初期値 |
| Read Only | ローカルの一回許可後に利用可 | 利用可 |
| Read / Write | 全対象で未開放 | ローカル grant 後に `/data/` で利用可 |
| Maintenance | USB の通常操作としては未開放。既存 LFS 管理は従来の資格と承認に従う | 明示 grant 後の読み取りのみ |

## 将来の書込みを開放する条件

- 専用のユーザーデータ領域で canonical UTF-8 を検査する。NFC/NFD を変換せず、区切り別名、FAT の大小文字・末尾・短名 alias、内部 staging 名の解釈をバックエンドの規則と照合する。既存ファイルや実行可能ファイルを大小文字違いで迂回できないことを確認する。
- 同じボリュームの非公開、一意な一時ファイルへ排他的に書く。上限と空き容量を検査し、512 B の VFS Exchange を使って非同期完了を待つ。容量不足や short write は失敗扱いにする。Sync、Close、再読込による長さ・CRC 検証に成功したら公開する。
- VFS 1.1 の RENAME は既存宛先を置換する。将来の新規公開には VFS 側で原子的な no-replace admission が必要で、STAT と RENAME を別々に呼ぶ方式には並行作成時の競合が残る。対象バックエンドで原子性と電源断後の名前・データを資格化するまで置換を開放しない。
- 未完了 staging を回収する。電源断後の staging の診断・回収手段、AGAIN／BUSY 等の再試行、保存ファイルの use-after-close 対策を決める。遅延完了は世代と所有者を照合する。停止時に backend が静止しない場合は既存 Core の隔離規則を使う。
- Flash の消去／program は従来の VFS と Flash Arbiter の許可に従う。Core1、DMA、IRQ、XIP lease 競合を実測し、保存済みデータと実行中の XAP/XSV を守る。通常ファイルの upload で LDX1／LDH1 extent、起動設定、モジュールのインストールを扱わない。

Mock の staging はホストメモリ上の配列。Sync や NOR media、物理電源断の証跡としては利用できない。
