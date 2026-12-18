// SPDX-FileCopyrightText: 2026 Siska Tech
// SPDX-License-Identifier: BSD-3-Clause

export const MAX_PAYLOAD = 524;
export const MAX_FILE = 16 * 1024 * 1024;
export const CHUNK = 512;
export const MAX_PATH = 255;
export const VERSION = 1;
export const HEADER = 20;
export const FRAME = HEADER + MAX_PAYLOAD + 4;
export const OP = {
  HELLO: 1, GET_CAPABILITIES: 2, GET_DEVICE_INFO: 3, LIST_VOLUMES: 4,
  LIST_DIR: 5, STAT: 6, OPEN_READ: 7, READ: 8, CLOSE: 9, BEGIN_WRITE: 10,
  WRITE_CHUNK: 11, COMMIT_WRITE: 12, ABORT_WRITE: 13, MKDIR: 14,
  REMOVE: 15, RENAME: 16, GET_SPACE: 17, CANCEL: 18, DISCONNECT: 19,
} as const;
export const STATUS = {
  INVALID: 1, VERSION: 2, CRC: 3, STALE_SESSION: 4, SEQUENCE: 5,
  READ_ONLY: 6, NOT_FOUND: 7, STALE_HANDLE: 8, BUSY: 9, IO: 10,
  UNSUPPORTED: 11, NO_SPACE: 12, TOO_LARGE: 13, EXISTS: 14,
  NOT_EMPTY: 15, VERIFY_FAILED: 16, DENIED: 17,
} as const;
export type Operation = typeof OP[keyof typeof OP];
export const empty: Uint8Array = new Uint8Array();
const magic = Uint8Array.of(76, 68, 85, 70);
const utf8 = new TextEncoder();
export const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
export const u16 = (n: number) => Uint8Array.of(n & 255, (n >>> 8) & 255);
export const u32 = (n: number) => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);

export function join(...chunks: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export function crcUpdate(state: number, bytes: Uint8Array): number {
  for (const byte of bytes) {
    state ^= byte;
    for (let bit = 0; bit < 8; bit++) state = (state >>> 1) ^ (0xedb88320 & -(state & 1));
  }
  return state;
}
export const crc32 = (bytes: Uint8Array) => (~crcUpdate(-1, bytes)) >>> 0;

export class ProtocolError extends Error {
  status: number;
  constructor(status: number) {
    super(Object.entries(STATUS).find(([, value]) => value === status)?.[0] ?? `Device error ${status}`);
    this.name = "ProtocolError";
    this.status = status;
  }
}

export function pathBytes(path: string): Uint8Array {
  const bytes = utf8.encode(path);
  if (bytes.length > MAX_PATH) throw new ProtocolError(STATUS.TOO_LARGE);
  if (path !== decoder.decode(bytes) || !path.startsWith("/") ||
      [...path].some((char) => char < " " || char === "\u007f" || char === "\\" || char === ":") ||
      (path !== "/" && path.slice(1).split("/").some((part) => ["", ".", ".."].includes(part)))) {
    throw new ProtocolError(STATUS.INVALID);
  }
  return bytes;
}

export interface Frame {
  op: number;
  status: number;
  generation: number;
  id: number;
  payload: Uint8Array;
}

export function encode({ op, status, generation, id, payload }: Frame): Uint8Array {
  if (payload.length > MAX_PAYLOAD) throw new ProtocolError(STATUS.TOO_LARGE);
  const bytes = new Uint8Array(HEADER + payload.length + 4);
  const fields = view(bytes);
  bytes.set(magic);
  bytes[4] = VERSION;
  bytes[5] = op;
  fields.setUint16(6, status, true);
  fields.setUint32(8, generation, true);
  fields.setUint32(12, id, true);
  fields.setUint16(16, payload.length, true);
  bytes.set(payload, HEADER);
  fields.setUint32(bytes.length - 4, crc32(bytes.subarray(0, -4)), true);
  return bytes;
}

export function frameSize(header: Uint8Array): number {
  if (header.length < HEADER || !magic.every((byte, index) => byte === header[index])) {
    throw new ProtocolError(STATUS.INVALID);
  }
  const length = view(header).getUint16(16, true);
  if (length > MAX_PAYLOAD) throw new ProtocolError(STATUS.TOO_LARGE);
  return HEADER + length + 4;
}

export function decode(bytes: Uint8Array): Frame {
  if (bytes.length !== frameSize(bytes)) throw new ProtocolError(STATUS.INVALID);
  const fields = view(bytes);
  if (fields.getUint32(bytes.length - 4, true) !== crc32(bytes.subarray(0, -4))) {
    throw new ProtocolError(STATUS.CRC);
  }
  if (bytes[4] !== VERSION) throw new ProtocolError(STATUS.VERSION);
  if (fields.getUint16(18, true) !== 0) throw new ProtocolError(STATUS.INVALID);
  return {
    op: bytes[5], status: fields.getUint16(6, true), generation: fields.getUint32(8, true),
    id: fields.getUint32(12, true), payload: bytes.subarray(HEADER, -4),
  };
}
