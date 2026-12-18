# LittleDOʳS LDUF v1 reference sources

The LDUF v1 specification and USBFILE reference client are Siska Tech assets.
Siska Tech authorizes redistribution under [BSD-3-Clause](LICENSE).
The reference snapshot comes from LittleDOʳS commit
`1468d87c1b7d57c082a8ac8df9777ecb37852cf9`. Runtime files, tests, and golden frames
come from `tools/usbfile`, and the three documents come from `docs`.
Studio builds the four runtime modules into browser ES modules with Node 24.
The runtime uses relative imports and standard platform APIs. The test runner
uses Node built-ins. There are no third-party runtime dependencies in this snapshot.

| File | Git blob |
| --- | --- |
| protocol.ts | 1039719d5d27bfe8991e5c0b287870a5f623b36f |
| client.ts | d96124dd2cb517467d54d2a59a33969e14257407 |
| web-serial.ts | 56daf2fd70055e31162672af20e7b8fdf632c335 |
| mock.ts | 3bc46b1a267dafaa1e046d749e481124ff1fc2ab |
| golden.hex | e530901676cba0531ab891311951471e6122f0a1 |
| client.test.ts | 57e27fbdb0ca1b41512d906c189d5238aa5e2bad |
| USB-FILE-PROTOCOL.md | 49a6b02d663cb5a60ae1ba431857d9344a168899 |
| USB-FILE-ERRORS.md | bff1c8caa2207de2d99c47bf413e5c907534efa0 |
| USB-FILE-SECURITY.md | 8be71c2d78aa8f9ce1e6060cd35ced3f2fa33d17 |

Studio adds SPDX and copyright headers, adjusts the specification's link to
the bundled golden frames, and supplies package metadata. The shipped wire
format, TypeScript logic, tests, and golden bytes are unchanged.
