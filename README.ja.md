# LittleFS Studio

**Explore. Edit. Verify.**

LittleFS v2イメージをブラウザ内で閲覧・編集・検証する、軽量な組込みストレージツールです。特定のボードに依存せずイメージを扱えます。ファイル内容を外部に送信する機能はありません。

[English](README.md) · [資格状況](release/QUALIFICATION.md)

[オンラインデモを開く](https://siska-tech.github.io/LittleFS-Studio/)。

## クイックスタート

1. Desktop ChromeまたはEdgeでStudioを開き、**サンプルを開く**を選びます。
2. **イメージを開く**から手元のLittleFSイメージを選ぶこともできます。原本はROで開きます。
3. **編集開始**で作業コピーを編集し、**検証**の後に**別名保存**から出力します。右クリックまたはShift+F10で、ファイルの検査、抽出、移動、削除を選べます。

## 対応機能

- **Software Qualified**。Image Explorer、Format／編集／出力、UTF-8テキスト編集、読み取り専用HEX、CRC-32／SHA-256、対応範囲内のlegacy移行。
- **Experimental / HW-PENDING**。USB保守／BOOTSELとUSBFILE Live ROは読み取り専用です。実機資格は保留中です。
- **実機では利用不可**。Live RWと未資格のFlash書込み。

対応イメージはLittleFS v2、4 KiBブロック、最大16 MiBです。新規Formatは128 KiB〜16 MiB、4 KiB単位です。テキスト編集は有効なUTF-8で最大1 MiB。使用量・空き容量は取得できた値だけを表示します。対応しない画像、無効な構造、未対応legacyメタデータは拒否します。未保存の作業コピーはブラウザを閉じると失われます。

実行エンジンは凍結版LittleCore-LittleFS 0.2.0-rc.2をRust/WASMにビルドしています。LittleDOʳSのXAP/XSVヘッダー検査はオプションです。汎用のLittleFSイメージ操作には不要です。

## USB接続

BOOTSELではボードを保守モードで起動し、**USB保守**から機器と対応プロファイルを選択して読み出します。消去・書込みはシミュレーションに限ります。

LiveではUSBFILE対応のPicoCalcまたはKAGURA-HD Hostを通常起動し、端末のShellで `USBFILE RO` を実行します。60秒以内にStudioでファイル用CDCを明示的に選択・確認し、HELLOを送信します。WindowsではデバイスマネージャーでShell用CDCとファイル用CDCを区別してください。再接続時は端末で再許可が必要です。サイズとCRCを検証したファイルだけをダウンロードできます。

[LDUF v1仕様](vendor/lduf/USB-FILE-PROTOCOL.md) · [参照クライアントの来歴](vendor/lduf/PROVENANCE.md)

## オフライン

配布束を展開し、Node.js 24で `node tools/serve.mjs` を実行します。[ローカルStudio](http://127.0.0.1:8765/) から利用できます。WebUSBは対応ブラウザと安全なコンテキストを必要とします。

BSD-3-Clause。 [ライセンス](LICENSE) · [第三者NOTICE](NOTICE.md)
