# LittleFS Studio

**Explore. Edit. Verify.**

A lightweight, browser-based LittleFS image editor and embedded storage toolkit. It works with generic LittleFS v2 images and runs a pure Rust filesystem engine through WebAssembly. Files stay on your device.

[日本語](README.ja.md) · [Qualification](release/QUALIFICATION.md) · [Maintenance](release/MAINTENANCE.md)

[Open the online demo](https://siska-tech.github.io/LittleFS-Studio/).

![LittleFS Studio Preview with the built-in sample](docs/preview.png)

## Quick start

1. Open Studio in desktop Chrome or Edge and click **Open sample**. The sample is generated in the browser and opens read-only.
2. Open one of your own LittleFS images or drop it onto the Image view.
3. Select **Start editing**, **Verify**, then **Save as** to export a separate working copy. Right-click a file or press Shift+F10 for inspection and file actions.

## Status

| Feature | Qualification |
| --- | --- |
| Image Explorer, Format, Edit, Export | Software qualified |
| UTF-8 Text Editor, read-only HEX, integrity checks | Software qualified |
| Legacy Migration | Software qualified within the supported geometry and metadata limits |
| USB Maintenance / BOOTSEL | Experimental, HW-PENDING. Read-only. |
| USBFILE Live RO | Experimental / HW-PENDING. Physical connections are read-only. |
| Physical Live RW and flash write | Unavailable |

The Image workflow supports LittleFS v2 with 4 KiB blocks and images up to 16 MiB. Format creates images from 128 KiB to 16 MiB, in 4 KiB increments. Text editing supports strict UTF-8 up to 1 MiB. Integrity and migration checks refuse unsupported structures. The original is retained. Export unsaved work before closing the tab. Unknown volume usage and free space stay unknown.

LittleCore-LittleFS 0.2.0-rc.2 provides the Rust engine. The optional LittleDOʳS Module Inspector reads XAP/XSV headers. Image Explorer works independently of LittleDOʳS.

## USB access

Use desktop Chrome or Edge over HTTPS or localhost. To read flash, enter BOOTSEL, select the board in **USB Maintenance**, and follow the read-only profile and backup controls. Flash writes are simulated only.

For Live, boot a USBFILE-enabled PicoCalc or KAGURA-HD Host normally and connect its data cable. Run `USBFILE RO` in the device's local Shell. Within 60 seconds, choose and confirm the **File CDC** port in Studio and send HELLO. Check the COM interface in Windows Device Manager before confirming. Shell CDC is a separate port. Reconnect with a fresh local grant. Downloads are offered only after size and CRC verification. Mock RO and Mock RW use in-browser data.

[LDUF v1 specification](vendor/lduf/USB-FILE-PROTOCOL.md) · [Reference client provenance](vendor/lduf/PROVENANCE.md)

## Offline and source builds

Extract the offline bundle and run `node tools/serve.mjs` with Node.js 24. Open [Studio on localhost](http://127.0.0.1:8765/). The bundle contains all runtime assets. USB access requires a supported browser and a secure context such as HTTPS or localhost.

Build the standalone Preview from source with Node.js 24 and Rust 1.99.0. The frozen RC.2 archive is verified locally. The WASM build does not resolve dependencies from a registry.

```sh
rustup toolchain install 1.99.0 --profile minimal --target wasm32-unknown-unknown
node tools/build.mjs
node tools/package-preview.mjs
node tools/serve.mjs
```

Licensed under [BSD-3-Clause](LICENSE). See [third-party notices](NOTICE.md).
