import { createRequire } from 'node:module';
import type { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { Buffer as RiftyBuffer } from '../../packages/io/src/index.ts';
import {
  type WebSocketBridgeFrame,
  WebSocketClientSocket,
  WebSocketUpgradeSocket,
} from '../../packages/net/src/http/upgrade-socket.ts';

const { Receiver, Sender } = createRequire(import.meta.url)('ws') as {
  Receiver: new (options: { isServer: boolean; maxPayload: number }) => Writable;
  Sender: {
    frame(data: Buffer, options: { mask: boolean; opcode: number; fin: boolean }): Buffer[];
  };
};

describe.each(['client', 'server'])('%s frame buffering against Node ws', (side) => {
  const mask = side === 'client';
  const frame = (opcode: number, data: Buffer, fin = true) =>
    Buffer.concat(Sender.frame(Buffer.from(data), { mask, opcode, fin }));

  function open(maxPayload: number, sendBridgeFrame: (f: WebSocketBridgeFrame) => void) {
    const opts = { cid: 'x', maxPayload, sendBridgeFrame };
    const socket = mask
      ? new WebSocketClientSocket(opts)
      : new WebSocketUpgradeSocket({ ...opts, protocols: [], url: 'ws://localhost/' });
    if (!mask)
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
      );
    return { socket, receiver: new Receiver({ isServer: mask, maxPayload }) };
  }

  it('keeps control frames outside the message limit and stops on split Close', async () => {
    const expected: unknown[] = [];
    const actual: unknown[] = [];
    const { socket, receiver } = open(3, (f) => {
      if (f.type === 'close') actual.push(['close', f.code, f.reason]);
      if (f.type !== 'msg') return;
      if (typeof f.data === 'string') actual.push(['text', f.data]);
      else actual.push([f.opcode, Buffer.from((f.data as Uint8Array).buffer)]);
    });
    const closed = new Promise((resolve) => socket.once('close', resolve));
    receiver.on('message', (data: Buffer) => expected.push(['text', data.toString()]));
    receiver.on('ping', (data: Buffer) => expected.push([9, data]));
    receiver.on('conclude', (code: number, reason: Buffer) =>
      expected.push(['close', code, reason.toString()]),
    );
    socket.on('error', (err) => actual.push(err));
    const tail = frame(1, Buffer.from('x'));
    const wire = Buffer.concat([
      frame(1, Buffer.of(0xe2), false),
      frame(9, Buffer.from('ping')),
      frame(0, Buffer.of(0x82, 0xac)),
      frame(8, Buffer.from([3, 232, 98, 121, 101])),
      tail,
    ]);
    // The last byte of Close and the unwanted frame arrive together.
    const end = wire.length - tail.length - 1;
    for (let i = 0; i < wire.length; ) {
      const part = wire.subarray(i, i === end ? wire.length : Math.min(i + 3, end));
      receiver.write(Buffer.from(part));
      const owned = RiftyBuffer.from(part);
      socket.write(owned);
      await new Promise<void>((resolve) => setImmediate(resolve));
      owned.fill(0);
      expect(actual).toEqual(expected);
      i += part.length;
    }
    expect(expected).toEqual([
      [9, Buffer.from('ping')],
      ['text', '€'],
      ['close', 1000, 'bye'],
    ]);
    WebSocketUpgradeSocket.receiveClose(socket, 1000, 'bye');
    socket.resume();
    expect(await closed).toBe(false);
    expect(actual).toEqual(expected);
  });

  for (const [opcode, length, error, code] of [
    [0, 126, 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH', 1009],
    [8, 1, 'WS_ERR_INVALID_CONTROL_PAYLOAD_LENGTH', 1002],
  ] as const) {
    it(`rejects ${error} on the header alone, before a slow or dropped body`, async () => {
      const closes: number[] = [];
      const { socket, receiver } = open(128, (f) => {
        if (f.type === 'close') closes.push(f.code!);
      });
      const errors: Error[] = [];
      socket.on('error', (e) => errors.push(e as Error));
      const closed = new Promise((resolve) => socket.once('close', resolve));
      const header = frame(opcode, Buffer.alloc(length)).subarray(0, length === 126 ? 4 : 2);
      const prefix = Buffer.concat([frame(2, Buffer.of(1, 2, 3), false), header.subarray(0, -1)]);
      receiver.write(Buffer.from(prefix));
      socket.write(prefix);
      expect(closes).toEqual([]);
      const last = header.subarray(-1);
      const rejected = new Promise<NodeJS.ErrnoException>((resolve) =>
        receiver.once('error', resolve),
      );
      receiver.write(last);
      socket.write(last);
      expect((await rejected).code).toBe(error);
      expect(closes).toEqual([code]);
      expect(await closed).toBe(true);
      expect(errors).toHaveLength(1);
    });
  }
});
