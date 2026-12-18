// SPDX-FileCopyrightText: 2026 Siska Tech
// SPDX-License-Identifier: BSD-3-Clause

import {
  type Operation, OP, STATUS, ProtocolError, CHUNK, MAX_FILE, VERSION, encode, decode,
  crcUpdate, pathBytes, decoder, join, u16, u32, view, empty,
} from "./protocol.ts";

export interface Transport {
  exchange(packet: Uint8Array): Promise<Uint8Array>;
  close(): Promise<void>;
}

export interface Entry {
  directory: boolean;
  readOnly: boolean;
  size: number;
}

function metadata(bytes: Uint8Array): Entry {
  if (bytes.length < 6 || ![1, 2].includes(bytes[0])) throw new ProtocolError(STATUS.INVALID);
  return { directory: bytes[0] === 2, readOnly: !!(bytes[1] & 1), size: view(bytes).getUint32(2, true) };
}

function exact(bytes: Uint8Array, size: number): Uint8Array {
  if (bytes.length !== size) throw new ProtocolError(STATUS.INVALID);
  return bytes;
}

export class Client {
  private transport: Transport;
  private generation = 0;
  private id = 0;
  private pending = false;
  private closed = false;
  private timeoutMs: number;

  constructor(transport: Transport, timeoutMs = 5000) {
    this.transport = transport;
    this.timeoutMs = timeoutMs;
  }

  private async request(op: Operation, payload = empty): Promise<Uint8Array> {
    if (this.pending) throw new ProtocolError(STATUS.BUSY);
    if (this.closed || (op === OP.HELLO ? this.id !== 0 : !this.generation) || this.id === 0xffffffff) {
      throw new ProtocolError(STATUS.STALE_SESSION);
    }
    this.pending = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const id = ++this.id;
      let response;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("USBFILE response timed out")), this.timeoutMs);
        });
        const frame = encode({ op, id, generation: this.generation, status: 0, payload });
        response = decode(await Promise.race([this.transport.exchange(frame), timeout]));
        if (response.id !== id || response.op !== (op | 0x80) ||
            !response.generation || (this.generation && response.generation !== this.generation)) {
          throw new ProtocolError(STATUS.STALE_SESSION);
        }
        if (response.status >= STATUS.VERSION && response.status <= STATUS.SEQUENCE) {
          throw new ProtocolError(response.status);
        }
      } catch (error) {
        this.closed = true;
        void this.transport.close().catch(() => {});
        throw error;
      }
      if (response.status) throw new ProtocolError(response.status);
      if (op === OP.HELLO) this.generation = response.generation;
      return response.payload;
    } finally {
      clearTimeout(timer);
      this.pending = false;
    }
  }

  async connect() {
    const selected = exact(await this.request(OP.HELLO, Uint8Array.of(1, VERSION)), 1);
    if (selected[0] !== VERSION) throw new ProtocolError(STATUS.VERSION);
    return { device: await this.deviceInfo(), capabilities: await this.capabilities() };
  }

  async deviceInfo() {
    const bytes = exact(await this.request(OP.GET_DEVICE_INFO), 2);
    return { board: bytes[0], transport: bytes[1] };
  }

  async capabilities() {
    const bytes = exact(await this.request(OP.GET_CAPABILITIES), 13);
    return {
      mode: bytes[0], operations: view(bytes).getUint32(1, true),
      chunk: view(bytes).getUint16(5, true), pathLimit: view(bytes).getUint16(7, true),
      fileLimit: view(bytes).getUint32(9, true),
    };
  }

  async volumes() {
    const [flags] = exact(await this.request(OP.LIST_VOLUMES), 1);
    return [{ id: 1, root: "/" }, { id: 2, root: "/sd" }, { id: 4, root: "/ram" }]
      .filter(({ id }) => flags & id);
  }

  async *list(path: string): AsyncGenerator<Entry & { name: string }> {
    const name = pathBytes(path);
    for (let index = 0; index <= 65535; index++) {
      const bytes = await this.request(OP.LIST_DIR, join(u32(index), name));
      if (!bytes.length) return;
      yield { ...metadata(bytes), name: decoder.decode(bytes.subarray(6)) };
    }
    throw new ProtocolError(STATUS.TOO_LARGE);
  }

  async stat(path: string) {
    return metadata(exact(await this.request(OP.STAT, pathBytes(path)), 6));
  }

  async space(volume: number) {
    const bytes = exact(await this.request(OP.GET_SPACE, Uint8Array.of(volume)), 9);
    return {
      total: bytes[0] & 1 ? view(bytes).getUint32(1, true) : null,
      free: bytes[0] & 2 ? view(bytes).getUint32(5, true) : null,
    };
  }

  async download(path: string, sink: (chunk: Uint8Array) => Promise<void>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const opened = exact(await this.request(OP.OPEN_READ, pathBytes(path)), 12);
    const token = opened.slice(0, 8);
    const size = view(opened).getUint32(8, true);
    let read = 0;
    let state = -1;
    try {
      while (read < size) {
        signal?.throwIfAborted();
        const limit = Math.min(CHUNK, size - read);
        const chunk = await this.request(OP.READ, join(token, u16(limit)));
        if (!chunk.length || chunk.length > limit) throw new Error("USBFILE download size changed");
        state = crcUpdate(state, chunk);
        read += chunk.length;
        await sink(chunk);
      }
      signal?.throwIfAborted();
      const remote = view(exact(await this.request(OP.CLOSE, token), 4)).getUint32(0, true);
      const checksum = (~state) >>> 0;
      if (checksum !== remote) throw new ProtocolError(STATUS.VERIFY_FAILED);
      return { size, crc32: checksum };
    } catch (error) {
      await this.request(OP.CANCEL).catch(() => {});
      throw error;
    }
  }

  async upload(path: string, size: number, source: AsyncIterable<Uint8Array>, signal?: AbortSignal) {
    if (!Number.isInteger(size) || size < 0 || size > MAX_FILE) throw new ProtocolError(STATUS.TOO_LARGE);
    signal?.throwIfAborted();
    const token = exact(await this.request(OP.BEGIN_WRITE, join(u32(size), pathBytes(path))), 8);
    let offset = 0;
    let state = -1;
    try {
      for await (const bytes of source) {
        if (bytes.length > size - offset) throw new Error("USBFILE upload exceeds declared size");
        for (let index = 0; index < bytes.length; index += CHUNK) {
          signal?.throwIfAborted();
          const chunk = bytes.subarray(index, index + CHUNK);
          await this.request(OP.WRITE_CHUNK, join(token, u32(offset), chunk));
          state = crcUpdate(state, chunk);
          offset += chunk.length;
        }
      }
      signal?.throwIfAborted();
      if (offset !== size) throw new Error("USBFILE upload ended before declared size");
      const checksum = (~state) >>> 0;
      const remote = view(exact(await this.request(OP.COMMIT_WRITE, join(token, u32(checksum))), 4)).getUint32(0, true);
      if (checksum !== remote) throw new ProtocolError(STATUS.VERIFY_FAILED);
      return { size, crc32: checksum };
    } catch (error) {
      await this.request(OP.ABORT_WRITE, token).catch(() => {});
      throw error;
    }
  }

  async rename(oldPath: string, newPath: string) {
    const old = pathBytes(oldPath);
    await this.request(OP.RENAME, join(u16(old.length), old, pathBytes(newPath)));
  }

  async remove(path: string) { await this.request(OP.REMOVE, pathBytes(path)); }
  async mkdir(path: string) { await this.request(OP.MKDIR, pathBytes(path)); }
  async cancel() { await this.request(OP.CANCEL); }

  async disconnect() {
    try {
      if (!this.closed && this.generation) await this.request(OP.DISCONNECT);
    } finally {
      this.closed = true;
      await this.transport.close();
    }
  }
}
