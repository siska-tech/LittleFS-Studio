# 0.1.0 Preview qualification

| Feature | Evidence |
| --- | --- |
| Image Explorer, format, edit and export | Software qualified. Windows Chrome and Edge, Rust/WASM and pinned C LittleFS v2.11.3. |
| UTF-8 editor, read-only HEX, CRC-32 and SHA-256 | Software qualified. Strict UTF-8, read-only binary views, and downloaded working-copy readback. |
| Supported legacy migration | Software qualified. Original preserved, unsupported metadata and invalid CTZ ownership refused, verified copy exported. |
| USB Maintenance / BOOTSEL | Experimental, HW-PENDING. Mock transport and software checks. Physical browser reads are unqualified. |
| USBFILE Live RO | Experimental / HW-PENDING. The bundled LDUF v1 client has Mock and model-level evidence. |
| Live RW or raw flash write on physical devices | Unavailable. |

The ST3 baseline qualified 84 existing checks, nine ST3 checks, seven tests of the frozen RC.2 format and migration implementation, and two browser checks of the offline bundle. Qualification for an actual USB transfer requires identified hardware and an approved firmware build. A chooser automation failure carries no evidence of a manual connection or a transfer.

Preview packaging uses relative URLs and was tested over HTTPS at the project subpath. See the repository's Actions tab for hosted CI and Pages deployment runs. Human third-party review is pending.
