// SPDX-FileCopyrightText: 2026 Siska Tech
// SPDX-License-Identifier: BSD-3-Clause

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "./client.ts";
import { MockDevice } from "./mock.ts";
import { openFilePort, type Port } from "./web-serial.ts";
import { OP, STATUS, ProtocolError, crc32, decode, encode, join, pathBytes, u32, empty } from "./protocol.ts";

function fixture() {
  const device = new MockDevice();
  device.files.set("/data/hello", Uint8Array.of(1, 2, 3));
  return device;
}

const status = (code: number) => (error: unknown) => error instanceof ProtocolError && error.status === code;
const bytes = (text: string) => new TextEncoder().encode(text);
const frame = (op: number, generation: number, id: number, payload = empty) =>
  encode({ op, generation, id, payload, status: 0 });
async function* chunks(value: Uint8Array) { yield value; }

test("golden packets round trip byte for byte and CRC agrees with IEEE reference", () => {
  const fixtures = readFileSync(new URL("./golden.hex", import.meta.url), "utf8").trim().split(/\r?\n/);
  for (const row of fixtures) {
    const [name, hex] = row.split(" ");
    const packet = Buffer.from(hex, "hex");
    assert.equal(Buffer.from(encode(decode(packet))).toString("hex"), hex, name);
  }
  assert.equal(crc32(bytes("123456789")), 0xcbf43926);
});

test("reference client browses and streams files through the mock", async () => {
  const device = fixture();
  device.grant(2);
  const client = new Client(device.open());
  const info = await client.connect();
  assert.equal(info.capabilities.mode, 2);
  assert.deepEqual(await client.volumes(), [{ id: 1, root: "/" }]);
  assert.equal((await client.space(1)).free, device.capacity - 3);
  const list = [];
  for await (const entry of client.list("/data")) list.push(entry.name);
  assert.deepEqual(list, ["hello"]);
  const value = Uint8Array.from({ length: 1399 }, (_, index) => index & 255);
  const upload = await client.upload("/data/next", value.length, chunks(value));
  await client.rename("/data/next", "/data/moved");
  assert.equal((await client.stat("/data/moved")).size, value.length);
  const retrieved: Uint8Array[] = [];
  const download = await client.download("/data/moved", async (chunk) => { retrieved.push(chunk); });
  assert.deepEqual(join(...retrieved), value);
  assert.deepEqual(download, upload);
  await client.mkdir("/data/empty");
  await client.remove("/data/empty");
  await client.remove("/data/moved");
  await client.disconnect();
  assert.throws(() => device.open(), status(STATUS.DENIED));
});

test("read-only consent, protected namespace, no replacement and disk full", async () => {
  const device = fixture();
  device.grant(1);
  const ro = new Client(device.open());
  await ro.connect();
  await assert.rejects(ro.remove("/data/hello"), status(STATUS.READ_ONLY));
  await ro.disconnect();
  device.grant(2);
  const rw = new Client(device.open());
  await rw.connect();
  await assert.rejects(rw.upload("/data/hello", 0, chunks(empty)), status(STATUS.EXISTS));
  await assert.rejects(rw.upload("/data/TEST.XSV", 0, chunks(empty)), status(STATUS.DENIED));
  await assert.rejects(rw.rename("/data/hello", "/sys/hello"), status(STATUS.DENIED));
  await assert.rejects(rw.upload("/data/full", device.capacity, chunks(empty)), status(STATUS.NO_SPACE));
  assert.throws(() => pathBytes("/data/../sys"), status(STATUS.INVALID));
  assert.throws(() => pathBytes("/data/\ud800"), status(STATUS.INVALID));
  assert.notDeepEqual(pathBytes("/data/é"), pathBytes("/data/e\u0301"));
  await rw.disconnect();
});

test("duplicate write commits once, stale session and stale token are refused", async () => {
  const device = fixture();
  device.grant(2);
  const transport = device.open();
  const hello = frame(OP.HELLO, 0, 1, bytes("\x01\x01"));
  const generation = decode(await transport.exchange(hello)).generation;
  const start = decode(await transport.exchange(frame(OP.BEGIN_WRITE, generation, 2, join(u32(3), pathBytes("/data/new")))));
  const data = bytes("abc");
  const write = frame(OP.WRITE_CHUNK, generation, 3, join(start.payload, u32(0), data));
  assert.deepEqual(await transport.exchange(write), await transport.exchange(write));
  const commit = frame(OP.COMMIT_WRITE, generation, 4, join(start.payload, u32(crc32(data))));
  const first = await transport.exchange(commit);
  assert.equal(decode(first).status, 0);
  assert.deepEqual(await transport.exchange(commit), first);
  assert.equal(device.used(), 6);
  const stale = decode(await transport.exchange(frame(OP.ABORT_WRITE, generation, 5, start.payload)));
  assert.equal(stale.status, STATUS.STALE_HANDLE);
  const old = decode(await transport.exchange(frame(OP.REMOVE, generation - 1, 6, bytes("/data/new"))));
  assert.equal(old.status, STATUS.STALE_SESSION);
  assert.equal(device.files.size, 2);
});

test("aborted, disconnected, short and corrupt transfers never publish content", async () => {
  const device = fixture();
  device.grant(2);
  const transport = device.open();
  const generation = decode(await transport.exchange(frame(OP.HELLO, 0, 1, Uint8Array.of(1, 1)))).generation;
  const path = "/data/staged";
  const token = decode(await transport.exchange(frame(OP.BEGIN_WRITE, generation, 2, join(u32(4), bytes(path))))).payload;
  await transport.exchange(frame(OP.WRITE_CHUNK, generation, 3, join(token, u32(0), bytes("ab"))));
  const commit = frame(OP.COMMIT_WRITE, generation, 4, join(token, u32(0)));
  assert.equal(decode(await transport.exchange(commit)).status, STATUS.VERIFY_FAILED);
  await transport.close();
  assert.equal(device.files.has(path), false);

  device.grant(2);
  const client = new Client(device.open());
  await client.connect();
  const controller = new AbortController();
  async function* cancelAfterChunk() {
    yield bytes("ab");
    controller.abort();
    yield bytes("cd");
  }
  await assert.rejects(client.upload(path, 4, cancelAfterChunk(), controller.signal), { name: "AbortError" });
  await assert.rejects(client.upload(path, 4, chunks(bytes("ab"))), /ended before/);
  assert.equal(device.files.has(path), false);
  assert.equal((await client.upload(path, 2, chunks(bytes("ab")))).size, 2);
  await client.disconnect();
});

test("simulated VFS failure, mutation conflict, failed INIT and failed STOP release access", async () => {
  const device = fixture();
  device.grant(2);
  device.failStart = true;
  assert.throws(() => device.open(), status(STATUS.IO));
  assert.throws(() => device.open(), status(STATUS.DENIED));
  device.failStart = false;
  device.grant(2);
  const client = new Client(device.open());
  await client.connect();
  device.nextFailure = STATUS.IO;
  await assert.rejects(client.stat("/data/hello"), status(STATUS.IO));
  device.conflict = true;
  await assert.rejects(client.remove("/data/hello"), status(STATUS.BUSY));
  device.failStop = true;
  await assert.rejects(client.disconnect(), status(STATUS.IO));
  device.failStop = false;
  device.grant(1);
  const next = new Client(device.open());
  await next.connect();
  assert.equal((await next.stat("/data/hello")).size, 3);
  await next.disconnect();
});

test("reference client closes the transport on response timeout", async () => {
  let closed = false;
  const client = new Client({
    async exchange() { return new Promise(() => {}); },
    async close() { closed = true; },
  }, 15);
  await assert.rejects(client.connect(), /timed out/);
  assert.equal(closed, true);
});

test("Web Serial adapter handles arbitrary stream fragments and drops DTR", async () => {
  const device = fixture();
  device.grant(1);
  const transport = device.open();
  let sink!: ReadableStreamDefaultController<Uint8Array>;
  const signals: boolean[] = [];
  const port: Port = {
    async open() {},
    readable: new ReadableStream({ start(controller) { sink = controller; } }),
    writable: new WritableStream({
      async write(packet) {
        const reply = await transport.exchange(packet);
        for (let offset = 0; offset < reply.length; offset += 3) {
          sink.enqueue(reply.slice(offset, offset + 3));
        }
      },
    }),
    async setSignals({ dataTerminalReady }) { signals.push(dataTerminalReady); },
    async close() { await transport.close(); },
  };
  const client = new Client(await openFilePort(port));
  await client.connect();
  assert.equal((await client.stat("/data/hello")).size, 3);
  await client.disconnect();
  assert.deepEqual(signals, [true, false]);
});
