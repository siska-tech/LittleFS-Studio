// SPDX-FileCopyrightText: 2026 Siska Tech
// SPDX-License-Identifier: BSD-3-Clause

import type { Transport } from "./client.ts";
import { FRAME, HEADER, frameSize } from "./protocol.ts";

/** Structural subset of the browser SerialPort. Pass a port chosen by the user. */
export interface Port {
  open(options: { baudRate: number }): Promise<void>;
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  setSignals(signals: { dataTerminalReady: boolean }): Promise<void>;
  close(): Promise<void>;
}

export async function openFilePort(port: Port): Promise<Transport> {
  await port.open({ baudRate: 115200 });
  if (!port.readable || !port.writable) {
    await port.close();
    throw new Error("USBFILE port streams are missing");
  }
  const reader = port.readable.getReader();
  const writer = port.writable.getWriter();
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    await port.setSignals({ dataTerminalReady: false }).catch(() => {});
    await Promise.allSettled([reader.cancel(), writer.abort()]);
    reader.releaseLock();
    writer.releaseLock();
    await port.close();
  })();
  try {
    await port.setSignals({ dataTerminalReady: true });
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }

  return {
    close,
    async exchange(packet) {
      if (closing) throw new Error("USBFILE port is closed");
      await writer.write(packet);
      const bytes = new Uint8Array(FRAME);
      let offset = 0;
      let expected = 0;
      while (!expected || offset < expected) {
        const { done, value } = await reader.read();
        if (done || !value) throw new Error("USBFILE disconnected during a response");
        if (value.length > bytes.length - offset) throw new Error("USBFILE response exceeds frame bound");
        bytes.set(value, offset);
        offset += value.length;
        if (!expected && offset >= HEADER) expected = frameSize(bytes);
        if (expected && offset > expected) throw new Error("USBFILE unexpected bytes after response");
      }
      return bytes.subarray(0, offset);
    },
  };
}
