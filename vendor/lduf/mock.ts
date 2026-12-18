// SPDX-FileCopyrightText: 2026 Siska Tech
// SPDX-License-Identifier: BSD-3-Clause

import type { Transport } from "./client.ts";
import {
  OP, STATUS, ProtocolError, type Frame, CHUNK, MAX_FILE, MAX_PATH, VERSION,
  crc32, crcUpdate, decode, encode, pathBytes, decoder, join, u16, u32, view, empty,
} from "./protocol.ts";

const fail = (status: number): never => { throw new ProtocolError(status); };
type Read = { token: Uint8Array; data: Uint8Array; path: string; offset: number; crc: number };
type Write = { token: Uint8Array; path: string; data: Uint8Array; offset: number };

export class MockDevice {
  readonly files = new Map<string, Uint8Array>();
  readonly directories = new Set(["/", "/data"]);
  mode: 0 | 1 | 2 | 3 = 0;
  capacity = 64 * 1024;
  nextFailure = 0;
  conflict = false;
  failStart = false;
  failStop = false;
  private generation = 0;
  private active = false;

  /** Models a local user action. Each grant can open one connection. */
  grant(mode: 1 | 2 | 3) { this.mode = mode; }
  revoke() { this.mode = 0; }

  used(): number {
    let count = 0;
    for (const bytes of this.files.values()) count += bytes.length;
    return count;
  }

  open(): Transport {
    if (this.active) fail(STATUS.BUSY);
    const mode = this.mode;
    if (!mode || this.failStart) {
      this.revoke();
      fail(!mode ? STATUS.DENIED : STATUS.IO);
    }
    this.active = true;
    const generation = ++this.generation;
    let last: { request: Uint8Array; reply: Uint8Array; id: number } | undefined;
    let closed = false;
    let handleSequence = 0;
    let read: Read | undefined;
    let write: Write | undefined;
    let finished = false;

    const teardown = () => {
      if (closed) return;
      closed = true;
      read = undefined;
      write = undefined;
      this.active = false;
      this.revoke();
    };
    const token = () => join(u32(++handleSequence), u32(generation));
    const matching = (expected: Uint8Array | undefined, actual: Uint8Array) =>
      !!expected && actual.length === 8 && expected.every((byte, i) => actual[i] === byte);
    const parent = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
    const exists = (path: string) => this.files.has(path) || this.directories.has(path);
    const writable = (path: string) => path.startsWith("/data/") &&
      path.slice(6).split("/").every((part) =>
        !part.startsWith(".") && !/[. ]$/u.test(part) &&
        !/\.(xap|xsv|sys|bat)$/iu.test(part) && !/[<>"|?*]/u.test(part));
    const parsePath = (bytes: Uint8Array) => {
      let path;
      try { path = decoder.decode(bytes); } catch { return fail(STATUS.INVALID); }
      pathBytes(path);
      return path;
    };
    const writePath = (bytes: Uint8Array) => {
      const path = parsePath(bytes);
      if (!writable(path)) fail(STATUS.DENIED);
      if (!this.directories.has(parent(path))) fail(STATUS.NOT_FOUND);
      return path;
    };
    const stat = (path: string) => {
      const directory = this.directories.has(path);
      if (!exists(path)) fail(STATUS.NOT_FOUND);
      return join(Uint8Array.of(directory ? 2 : 1, mode === 2 && writable(path) ? 0 : 1),
        u32(this.files.get(path)?.length ?? 0));
    };
    const free = () => Math.max(0, this.capacity - this.used());

    const operate = ({ op, payload: p }: Frame): Uint8Array => {
      if (op >= OP.BEGIN_WRITE && op <= OP.RENAME) {
        if (mode !== 2) fail(STATUS.READ_ONLY);
        if (this.conflict) fail(STATUS.BUSY);
      }
      if (op !== OP.HELLO && this.nextFailure) {
        const error = this.nextFailure;
        this.nextFailure = 0;
        fail(error);
      }
      switch (op) {
        case OP.HELLO:
          if (last || p.length !== 2 || !p[0] || p[0] > VERSION || p[1] < VERSION) {
            fail(STATUS.VERSION);
          }
          return Uint8Array.of(VERSION);
        case OP.GET_DEVICE_INFO:
          if (!p.length) return Uint8Array.of(0, 0);
          break;
        case OP.GET_CAPABILITIES: {
          if (p.length) break;
          const operations = mode === 2 ? 0x7ffff : 0x701ff;
          return join(Uint8Array.of(mode), u32(operations), u16(CHUNK), u16(MAX_PATH), u32(MAX_FILE));
        }
        case OP.LIST_VOLUMES:
          if (!p.length) return Uint8Array.of(1);
          break;
        case OP.GET_SPACE:
          if (p.length === 1 && p[0] === 1) {
            return join(Uint8Array.of(3), u32(this.capacity), u32(Math.max(0, free() - (write?.offset ?? 0))));
          }
          fail(STATUS.NOT_FOUND);
          break;
        case OP.STAT:
          return stat(parsePath(p));
        case OP.LIST_DIR: {
          if (p.length < 5) break;
          const path = parsePath(p.subarray(4));
          if (!this.directories.has(path)) fail(STATUS.NOT_FOUND);
          const index = view(p).getUint32(0, true);
          if (index > 65535) break;
          const entry = [...this.directories, ...this.files.keys()]
            .filter((name) => name !== path && parent(name) === path).sort()[index];
          return entry ? join(stat(entry), new TextEncoder().encode(entry.slice(entry.lastIndexOf("/") + 1))) : empty;
        }
        case OP.OPEN_READ: {
          if (read || write) fail(STATUS.BUSY);
          const path = parsePath(p);
          const data = this.files.get(path) ?? fail(STATUS.NOT_FOUND);
          if (data.length > MAX_FILE) fail(STATUS.TOO_LARGE);
          read = { token: token(), path, data, offset: 0, crc: -1 };
          return join(read.token, u32(data.length));
        }
        case OP.READ: {
          if (p.length !== 10) break;
          const current = read ?? fail(STATUS.STALE_HANDLE);
          if (!matching(current.token, p.subarray(0, 8))) fail(STATUS.STALE_HANDLE);
          const size = view(p).getUint16(8, true);
          if (!size || size > CHUNK) break;
          const bytes = current.data.subarray(current.offset, current.offset + size);
          current.offset += bytes.length;
          current.crc = crcUpdate(current.crc, bytes);
          return bytes;
        }
        case OP.CLOSE: {
          const current = read ?? fail(STATUS.STALE_HANDLE);
          if (!matching(current.token, p)) fail(STATUS.STALE_HANDLE);
          read = undefined;
          return u32(~current.crc);
        }
        case OP.BEGIN_WRITE: {
          if (p.length < 5) break;
          if (read || write) fail(STATUS.BUSY);
          const path = writePath(p.subarray(4));
          const size = view(p).getUint32(0, true);
          if (size > MAX_FILE) fail(STATUS.TOO_LARGE);
          if (size > free()) fail(STATUS.NO_SPACE);
          if (exists(path)) fail(STATUS.EXISTS);
          write = { token: token(), path, data: new Uint8Array(size), offset: 0 };
          return write.token;
        }
        case OP.WRITE_CHUNK: {
          if (p.length <= 12 || p.length > 12 + CHUNK) break;
          const current = write ?? fail(STATUS.STALE_HANDLE);
          if (!matching(current.token, p.subarray(0, 8))) fail(STATUS.STALE_HANDLE);
          const bytes = p.subarray(12);
          if (view(p).getUint32(8, true) !== current.offset || bytes.length > current.data.length - current.offset) {
            fail(STATUS.INVALID);
          }
          if (current.offset + bytes.length > free()) fail(STATUS.NO_SPACE);
          current.data.set(bytes, current.offset);
          current.offset += bytes.length;
          return empty;
        }
        case OP.COMMIT_WRITE: {
          if (p.length !== 12) break;
          const current = write ?? fail(STATUS.STALE_HANDLE);
          if (!matching(current.token, p.subarray(0, 8))) fail(STATUS.STALE_HANDLE);
          const checksum = crc32(current.data);
          if (current.offset !== current.data.length || checksum !== view(p).getUint32(8, true)) {
            fail(STATUS.VERIFY_FAILED);
          }
          if (current.offset > free()) fail(STATUS.NO_SPACE);
          if (exists(current.path)) fail(STATUS.EXISTS);
          this.files.set(current.path, current.data);
          write = undefined;
          return u32(checksum);
        }
        case OP.ABORT_WRITE:
          if (!write || !matching(write.token, p)) fail(STATUS.STALE_HANDLE);
          write = undefined;
          return empty;
        case OP.MKDIR: {
          const path = writePath(p);
          if (exists(path)) fail(STATUS.EXISTS);
          this.directories.add(path);
          return empty;
        }
        case OP.REMOVE: {
          const path = writePath(p);
          if (read?.path === path || write?.path === path) fail(STATUS.BUSY);
          if ([...this.files.keys(), ...this.directories].some((child) => child.startsWith(path + "/"))) {
            fail(STATUS.NOT_EMPTY);
          }
          if (!this.files.delete(path) && !this.directories.delete(path)) fail(STATUS.NOT_FOUND);
          return empty;
        }
        case OP.RENAME: {
          if (p.length < 4) break;
          const split = 2 + view(p).getUint16(0, true);
          const old = writePath(p.subarray(2, split));
          const next = writePath(p.subarray(split));
          if (read?.path === old || write?.path === old || write?.path === next) fail(STATUS.BUSY);
          if (exists(next)) fail(STATUS.EXISTS);
          const value = this.files.get(old);
          if (!value) {
            if (this.directories.has(old)) fail(STATUS.UNSUPPORTED);
            return fail(STATUS.NOT_FOUND);
          }
          this.files.set(next, value);
          this.files.delete(old);
          return empty;
        }
        case OP.CANCEL:
          if (p.length) break;
          read = undefined;
          write = undefined;
          return empty;
        case OP.DISCONNECT:
          if (p.length) break;
          finished = true;
          return empty;
        default:
          return fail(STATUS.UNSUPPORTED);
      }
      return fail(STATUS.INVALID);
    };

    return {
      close: async () => {
        teardown();
        if (this.failStop) fail(STATUS.IO);
      },
      exchange: async (bytes) => {
        if (closed || !this.mode) {
          teardown();
          fail(STATUS.STALE_SESSION);
        }
        let frame: Frame;
        try { frame = decode(bytes); } catch (error) { teardown(); throw error; }
        let status = 0;
        let payload = empty;
        if (last && last.request.length === bytes.length && last.request.every((b, i) => bytes[i] === b)) {
          return last.reply.slice();
        }
        try {
          if (frame.generation !== (last ? generation : 0) || (!last && frame.op !== OP.HELLO)) {
            fail(STATUS.STALE_SESSION);
          }
          if (frame.id !== (last?.id ?? 0) + 1) fail(STATUS.SEQUENCE);
          if (frame.status || frame.op & 0x80) fail(STATUS.INVALID);
          payload = operate(frame);
        } catch (error) {
          if (!(error instanceof ProtocolError)) throw error;
          status = error.status;
        }
        const reply = encode({ op: frame.op | 0x80, id: frame.id, generation, status, payload });
        if (finished || (status >= STATUS.VERSION && status <= STATUS.SEQUENCE)) teardown();
        else last = { request: bytes.slice(), reply, id: frame.id };
        return reply.slice();
      },
    };
  }
}
