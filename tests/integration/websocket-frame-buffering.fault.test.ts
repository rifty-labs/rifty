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
  Receiver: new (options: {
    isServer: boolean;
    maxPayload: number;
    allowSynchronousEvents?: boolean;
  }) => Writable;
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

  it('finishes pending data before an asynchronous Close reply, then drains to EOF', async () => {
    const expected: string[] = [];
    const actual: string[] = [];
    const events: string[] = [];
    const { socket, receiver } = open(32, (f) => {
      if (f.type === 'msg') actual.push(String(f.data));
      if (f.type === 'close') actual.push(`${f.code} ${f.reason}`);
    });
    receiver.on('message', (data: Buffer) => expected.push(data.toString()));
    receiver.on('conclude', (code: number, reason: Buffer) => expected.push(`${code} ${reason}`));

    const last = frame(0, Buffer.from('€'));
    const prefix = Buffer.concat([frame(1, Buffer.from('cost '), false), last.subarray(0, -1)]);
    receiver.write(Buffer.from(prefix));
    socket.write(prefix);
    expect(actual).toEqual([]);

    // A real ws receiver can defer the message ahead of Close until another turn.
    const incoming = new Receiver({
      isServer: !mask,
      maxPayload: 32,
      allowSynchronousEvents: false,
    });
    incoming.on('message', (data: Buffer) => events.push(data.toString()));
    incoming.on('conclude', (code: number, reason: Buffer) => {
      events.push(`peer ${code} ${reason}`);
      setImmediate(() => {
        const body = Buffer.alloc(2 + reason.length);
        body.writeUInt16BE(code);
        body.set(reason, 2);
        const reply = Buffer.concat([
          last.subarray(-1),
          frame(8, body),
          frame(1, Buffer.from('late')),
        ]);
        receiver.write(Buffer.from(reply));
        socket.end(reply, (err) => events.push(err?.message ?? 'replied'));
      });
    });
    socket.on('data', (chunk) => incoming.write(Buffer.from(chunk as Uint8Array)));
    socket.on('finish', () => events.push('finish'));
    socket.on('end', () => events.push('end'));
    const closed = new Promise((resolve) => socket.once('close', resolve));
    WebSocketUpgradeSocket.receive(socket, 'request');
    WebSocketUpgradeSocket.receiveClose(socket, 1000, 'bye');
    expect(await closed).toBe(false);
    expect(events).toEqual(['request', 'peer 1000 bye', 'replied', 'finish', 'end']);
    expect(expected).toEqual(['cost €', '1000 bye']);
    expect(actual).toEqual(expected);
  });

  it('matches ws when a message callback ends with a split invalid Close reason', async () => {
    const bad = frame(8, Buffer.of(3, 232, 255));
    const prefix = Buffer.concat([frame(1, Buffer.from('first')), bad.subarray(0, -1)]);
    const tail = Buffer.concat([bad.subarray(-1), frame(1, Buffer.from('late'))]);
    const expected: string[] = [];
    const actual: string[] = [];
    const codes: number[] = [];
    const { socket, receiver } = open(32, (f) => {
      if (f.type === 'close') codes.push(f.code!);
      if (f.type !== 'msg') return;
      actual.push(String(f.data));
      if (f.data === 'first') socket.end(tail, (err) => actual.push(err ? 'rejected' : 'finished'));
    });
    receiver.on('message', (data: Buffer) => {
      expected.push(data.toString());
      if (data.toString() === 'first')
        receiver.end(Buffer.from(tail), (err?: Error | null) =>
          expected.push(err ? 'rejected' : 'finished'),
        );
    });
    receiver.on('error', (err: NodeJS.ErrnoException) => expected.push(err.code!));
    socket.on('error', (err) => actual.push((err as Error).message));
    const done = new Promise<void>((resolve) => receiver.once('close', () => resolve()));
    const closed = new Promise((resolve) => socket.once('close', resolve));
    receiver.write(Buffer.from(prefix));
    socket.write(prefix);
    await done;
    expect(await closed).toBe(true);
    expect(expected).toEqual(['first', 'rejected', 'WS_ERR_INVALID_UTF8']);
    expect(actual).toEqual(['first', 'rejected', 'invalid utf-8 websocket close reason']);
    expect(codes).toEqual([1007]);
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
