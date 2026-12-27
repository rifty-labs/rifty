import { Buffer as RiftyBuffer } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import {
  type WebSocketBridgeFrame,
  WebSocketClientSocket,
  WebSocketUpgradeSocket,
} from './upgrade-socket.ts';

const HANDSHAKE_101 =
  'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n';

function acceptedUpgradeSocket(opts: { readonly maxPayload?: number } = {}): {
  socket: WebSocketUpgradeSocket;
  data: Buffer[];
  bridge: WebSocketBridgeFrame[];
} {
  const bridge: WebSocketBridgeFrame[] = [];
  const socket = new WebSocketUpgradeSocket({
    cid: 'c1',
    url: 'ws://example/socket',
    protocols: [],
    maxPayload: opts.maxPayload,
    sendBridgeFrame: (f) => bridge.push(f),
  });
  const data: Buffer[] = [];
  socket.on('data', (d) => data.push(d as Buffer));
  socket.write(Buffer.from(HANDSHAKE_101, 'latin1'));
  return { socket, data, bridge };
}

/** Capture the first frame the egress socket writes toward the real `ws` client. */
function closeFrameFor(code: number, reason = ''): Buffer {
  const socket = new WebSocketClientSocket({ cid: 'c1', sendBridgeFrame: () => {} });
  const frames: Buffer[] = [];
  socket.on('data', (d) => frames.push(d as Buffer));
  WebSocketUpgradeSocket.receiveClose(socket, code, reason);
  return frames[0] ?? Buffer.alloc(0);
}

function bridgeCloseFromServerFrames(
  frames: readonly Buffer[],
  opts: { readonly maxPayload?: number } = {},
): WebSocketBridgeFrame | undefined {
  const { socket, bridge } = acceptedUpgradeSocket(opts);
  socket.on('error', () => {});
  bridge.length = 0;
  for (const frame of frames) socket.write(frame);
  return bridge.find((frame) => frame.type === 'close');
}

function bridgeCloseFromClientFrames(
  frames: readonly Buffer[],
  opts: { readonly maxPayload?: number } = {},
): WebSocketBridgeFrame | undefined {
  const bridge: WebSocketBridgeFrame[] = [];
  const socket = new WebSocketClientSocket({
    cid: 'c1',
    maxPayload: opts.maxPayload,
    sendBridgeFrame: (frame) => bridge.push(frame),
  });
  socket.on('error', () => {});
  for (const frame of frames) socket.write(frame);
  return bridge.find((frame) => frame.type === 'close');
}

function encodeTestFrame(
  opcode: number,
  payload: Buffer,
  opts: {
    readonly fin?: boolean;
    readonly masked?: boolean;
    readonly rsv?: number;
    readonly declaredLength?: number;
  } = {},
): Buffer {
  const declaredLength = opts.declaredLength ?? payload.length;
  const first = (opts.fin === false ? 0 : 0x80) | (opts.rsv ?? 0) | opcode;
  const lengthBytes =
    declaredLength < 126
      ? Buffer.from([declaredLength])
      : declaredLength <= 0xffff
        ? Buffer.from([126, (declaredLength >>> 8) & 0xff, declaredLength & 0xff])
        : (() => {
            const out = Buffer.alloc(9);
            out[0] = 127;
            out.writeBigUInt64BE(BigInt(declaredLength), 1);
            return out;
          })();
  if (!opts.masked) return Buffer.concat([Buffer.from([first]), lengthBytes, payload]);
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] = masked[i]! ^ mask[i % 4]!;
  lengthBytes[0] = lengthBytes[0]! | 0x80;
  return Buffer.concat([Buffer.from([first]), lengthBytes, mask, masked]);
}

describe('WebSocketClientSocket close-code egress to a real ws client', () => {
  it('sends a bodyless close for reserved codes that MUST NOT appear on the wire', () => {
    // 1004/1005/1006/1015 are reserved (RFC6455 §7.4.1) — a 2-byte body with
    // these codes is rejected by real `ws` as WS_ERR_INVALID_CLOSE_CODE.
    for (const reserved of [1005, 1015, 1004]) {
      const frame = closeFrameFor(reserved, 'x');
      expect(frame[0]! & 0x0f, `opcode for ${reserved}`).toBe(0x8); // close opcode
      expect(frame[1]! & 0x7f, `payload length for ${reserved}`).toBe(0); // bodyless
    }
  });

  it('still sends a 2-byte status body for sendable close codes', () => {
    const frame = closeFrameFor(1001, 'bye');
    expect(frame[0]! & 0x0f).toBe(0x8);
    expect(frame[1]! & 0x7f).toBe(2 + Buffer.byteLength('bye'));
    expect((frame[2]! << 8) | frame[3]!).toBe(1001);
  });
});

describe('WebSocketUpgradeSocket completes the closing handshake with the ws server', () => {
  it('finishes a Close reply before a following immediate without registered timers', async () => {
    const { socket } = acceptedUpgradeSocket();
    const events: string[] = [];
    socket.once('data', () => {
      socket.end(Buffer.from('880203e8', 'hex'), (err) => events.push(err?.message ?? 'reply'));
      setImmediate(() => {
        events.push(socket.destroyed ? 'already destroyed' : 'destroy');
        socket.destroy();
      });
    });
    WebSocketUpgradeSocket.receiveClose(socket, 1000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual(['reply', 'destroy']);
  });
  it('accepts a synchronous Close reply from the server receiver without pushing after EOF', async () => {
    const { socket, data, bridge } = acceptedUpgradeSocket();
    const frame = Buffer.from([0x88, 0x02, 0x03, 0xe8]);
    const errors: unknown[] = [];
    socket.on('error', (e) => errors.push(e));
    socket.once('data', () => socket.write(frame));
    const closed = new Promise((resolve) => socket.once('close', resolve));
    socket.write(frame);
    expect(await closed).toBe(false);
    expect(errors).toEqual([]);
    expect(data).toHaveLength(1);
    expect(bridge.filter((f) => f.type === 'close')).toHaveLength(1);
  });
  it('echoes a Close frame back to the server when the server initiates close, after its write()', async () => {
    const { socket, data, bridge } = acceptedUpgradeSocket();
    data.length = 0;

    // Server sends Close 1001 (unmasked, no reason): [0x88, 0x02, 0x03, 0xE9].
    socket.write(Buffer.from([0x88, 0x02, 0x03, 0xe9]));

    expect(bridge.some((f) => f.type === 'close' && f.from === 'server' && f.code === 1001)).toBe(
      true,
    );
    // Inside write() ws has not marked itself closing yet: a peer's reply there armed a second
    // 30 s close timer that nothing clears (ws 8.23, socket.io).
    expect(data).toEqual([]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    // Without a Close echo the ws server would conclude 1006 from socket EOF;
    // the transport must send a Close back to finish the handshake cleanly.
    const echo = data.find((d) => (d[0]! & 0x0f) === 0x8);
    expect(echo, 'must echo a Close frame to the ws server').toBeDefined();
    expect((echo![1]! & 0x80) !== 0).toBe(true); // client→server frames are masked
  });
});

describe('RFC6455 malformed frame handling', () => {
  const serverCases: Array<{
    readonly name: string;
    readonly frames: readonly Buffer[];
    readonly code: number;
    readonly reason: string;
  }> = [
    {
      name: 'rejects RSV bits without negotiated extensions',
      frames: [encodeTestFrame(0x1, Buffer.from('x'), { rsv: 0x40 })],
      code: 1002,
      reason: 'extensions are not negotiated',
    },
    {
      name: 'rejects invalid UTF-8 text frames',
      frames: [encodeTestFrame(0x1, Buffer.from([0xff]))],
      code: 1007,
      reason: 'invalid utf-8 websocket text frame',
    },
    {
      name: 'rejects one-byte close payloads',
      frames: [encodeTestFrame(0x8, Buffer.from([0x03]))],
      code: 1002,
      reason: 'invalid websocket close payload',
    },
    {
      name: 'rejects reserved received close codes',
      frames: [encodeTestFrame(0x8, Buffer.from([0x03, 0xee]))],
      code: 1002,
      reason: 'invalid websocket close code',
    },
    {
      name: 'rejects invalid UTF-8 close reasons',
      frames: [encodeTestFrame(0x8, Buffer.from([0x03, 0xe8, 0xff]))],
      code: 1007,
      reason: 'invalid utf-8 websocket close reason',
    },
    {
      name: 'rejects oversized control frames',
      frames: [encodeTestFrame(0x9, Buffer.alloc(126))],
      code: 1002,
      reason: 'websocket control frame too large',
    },
    {
      name: 'rejects fragmented control frames',
      frames: [encodeTestFrame(0x9, Buffer.from('x'), { fin: false })],
      code: 1002,
      reason: 'websocket control frame fragmented',
    },
    {
      name: 'rejects new data frames before a fragmented message completes',
      frames: [
        encodeTestFrame(0x1, Buffer.from('a'), { fin: false }),
        encodeTestFrame(0x1, Buffer.from('b')),
      ],
      code: 1002,
      reason: 'new websocket data frame before fragmented message completed',
    },
  ];

  for (const t of serverCases) {
    it(`server-to-client: ${t.name}`, () => {
      const close = bridgeCloseFromServerFrames(t.frames);

      expect(close?.code).toBe(t.code);
      expect(close?.reason).toContain(t.reason);
    });
  }

  it('client-to-server: rejects unmasked frames', () => {
    const close = bridgeCloseFromClientFrames([encodeTestFrame(0x1, Buffer.from('x'))]);

    expect(close?.code).toBe(1002);
    expect(close?.reason).toContain('unmasked websocket frame from client');
  });
});

describe('WebSocket upgrade sockets maxPayload', () => {
  it('closes 1009 when a declared server frame length exceeds maxPayload', () => {
    const close = bridgeCloseFromServerFrames(
      [encodeTestFrame(0x2, Buffer.alloc(0), { declaredLength: 6 })],
      { maxPayload: 5 },
    );

    expect(close?.code).toBe(1009);
    expect(close?.reason).toContain('websocket message too big');
  });

  it('closes 1009 when server fragments exceed maxPayload cumulatively', () => {
    const close = bridgeCloseFromServerFrames(
      [
        encodeTestFrame(0x1, Buffer.from('abc'), { fin: false }),
        encodeTestFrame(0x0, Buffer.from('def')),
      ],
      { maxPayload: 5 },
    );

    expect(close?.code).toBe(1009);
    expect(close?.reason).toContain('websocket message too big');
  });

  it('closes 1009 when client fragments exceed maxPayload cumulatively', () => {
    const close = bridgeCloseFromClientFrames(
      [
        encodeTestFrame(0x1, Buffer.from('abc'), { fin: false, masked: true }),
        encodeTestFrame(0x0, Buffer.from('def'), { masked: true }),
      ],
      { maxPayload: 5 },
    );

    expect(close?.code).toBe(1009);
    expect(close?.reason).toContain('websocket message too big');
  });

  it('treats maxPayload 0 as unlimited (ws semantics), not reject-everything', () => {
    // Real `ws` Receiver: maxPayload 0 disables the cap. A bare `len > 0` check
    // would invert this and close 1009 on any non-empty frame.
    const close = bridgeCloseFromServerFrames([encodeTestFrame(0x2, Buffer.alloc(64))], {
      maxPayload: 0,
    });

    expect(close).toBeUndefined();
  });
});

/**
 * Round-trip a text message through encodeFrame (server side) and parseFrame
 * (client side) so the 126/127 extended-length math is exercised on real bytes:
 * WebSocketUpgradeSocket.receive → masked text frame → clientSocket.write parses
 * it → bridge 'msg'. Guards the off-by-one boundaries (125/126, 0xffff/0x10000).
 */
function roundTripText(message: string): string | undefined {
  const up = new WebSocketUpgradeSocket({
    cid: 'u',
    url: 'ws://example/socket',
    protocols: [],
    sendBridgeFrame: () => {},
  });
  const frames: Buffer[] = [];
  up.on('data', (d) => frames.push(d as Buffer));
  WebSocketUpgradeSocket.receive(up, message);

  let received: WebSocketBridgeFrame | undefined;
  const client = new WebSocketClientSocket({
    cid: 'c',
    sendBridgeFrame: (f) => {
      received = f;
    },
  });
  for (const f of frames) client.write(f);
  return received?.type === 'msg' ? (received.data as string) : undefined;
}

describe('RFC6455 extended payload length (126/127) round-trips', () => {
  for (const size of [125, 126, 65535, 65536, 70000]) {
    it(`round-trips a ${size}-byte text frame through encode + parse`, () => {
      const message = 'x'.repeat(size);
      expect(roundTripText(message)).toBe(message);
    });
  }
});

describe('WebSocketUpgradeSocket.setTimeout', () => {
  it('fires a timeout event for a non-zero timeout', async () => {
    const s = new WebSocketUpgradeSocket({
      cid: 'u',
      url: 'ws://example/socket',
      protocols: [],
      sendBridgeFrame: () => {},
    });
    const fired = await Promise.race([
      new Promise<boolean>((resolve) => s.setTimeout(15, () => resolve(true))),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300)),
    ]);
    expect(fired).toBe(true);
    s.destroy();
  });

  it('setTimeout(0) disables the timer (no timeout event)', async () => {
    const s = new WebSocketUpgradeSocket({
      cid: 'u',
      url: 'ws://example/socket',
      protocols: [],
      sendBridgeFrame: () => {},
    });
    let fired = false;
    s.on('timeout', () => {
      fired = true;
    });
    s.setTimeout(0);
    await new Promise((r) => setTimeout(r, 50));
    expect(fired).toBe(false);
    s.destroy();
  });
});

describe.each(['server', 'client'] as const)('%s WebSocket frame buffering faults', (side) => {
  const masked = side === 'client';
  const binary = (data: Buffer) => encodeTestFrame(0x2, data, { masked });
  function open(onMessage?: () => void, maxPayload?: number) {
    const bridge: WebSocketBridgeFrame[] = [];
    const errors: Error[] = [];
    const opts = {
      cid: 'c1',
      maxPayload,
      sendBridgeFrame(frame: WebSocketBridgeFrame) {
        if (frame.type === 'open-ack') return;
        bridge.push(frame);
        if (frame.type === 'msg') onMessage?.();
      },
    };
    const socket = masked
      ? new WebSocketClientSocket(opts)
      : new WebSocketUpgradeSocket({ ...opts, url: 'ws://localhost/', protocols: [] });
    socket.on('error', (error) => errors.push(error as Error));
    const closed = new Promise((resolve) => socket.once('close', resolve));
    if (!masked) socket.write(HANDSHAKE_101);
    return { socket, bridge, errors, closed };
  }

  // Node ws Receiver stops at Close or invalid UTF-8 even within one write.
  for (const [opcode, data, code] of [
    [0x8, Buffer.alloc(0), 1005],
    [0x1, Buffer.from([255]), 1007],
  ] as const) {
    it(`does not forward a coalesced suffix after close ${code}`, async () => {
      const { socket, bridge, errors, closed } = open();
      socket.write(
        Buffer.concat([encodeTestFrame(opcode, data, { masked }), binary(Buffer.of(42))]),
      );
      expect(bridge).toMatchObject([{ type: 'close', code }]);
      if (code === 1005) WebSocketUpgradeSocket.receiveClose(socket, code);
      socket.resume();
      expect(await closed).toBe(code === 1007);
      expect(errors.map((e) => e.message)).toEqual(
        code === 1007 ? ['invalid utf-8 websocket text frame'] : [],
      );
    });
  }

  it('owns slow split headers, masks and payloads until the last byte', async () => {
    const { socket, bridge } = open();
    const payload = Buffer.alloc(65536, 'abcdef');
    const wire = binary(payload);
    for (let start = 0; start < wire.length; ) {
      const end = Math.min(start + (start < 14 ? 1 : 1001), wire.length);
      const part = wire.subarray(start, end);
      expect(bridge).toEqual([]);
      socket.write(part);
      await new Promise<void>((resolve) => setImmediate(resolve));
      part.fill(0);
      start = end;
    }
    expect(bridge).toHaveLength(1);
    const data = bridge[0]!.data as Uint8Array;
    expect(data.buffer.byteLength).toBe(payload.length);
    expect(payload.equals(data)).toBe(true);
    socket.destroy();
  });

  it('drops a split payload on socket loss', async () => {
    const { socket, bridge, closed } = open();
    const wire = binary(Buffer.alloc(4096));
    socket.write(wire.subarray(0, 1));
    await new Promise<void>((resolve) => setImmediate(resolve));
    socket.write(wire.subarray(1, -1));
    socket.destroy();
    expect(await closed).toBe(false);
    expect(bridge).toMatchObject([{ type: 'close', code: 1006 }]);
  });

  it('keeps the unread batch ahead of a reentrant write and isolates every payload', () => {
    const wire = RiftyBuffer.concat([
      binary(Buffer.of(1)),
      binary(Buffer.of(2)),
      binary(Buffer.of(3)),
    ]);
    const { socket, bridge } = open(() => {
      if (bridge.length === 1) {
        wire.fill(0);
        socket.write(binary(Buffer.of(4)));
      }
    });
    socket.write(wire);
    expect(bridge.map(({ data }) => [...new Uint8Array((data as Uint8Array).buffer)])).toEqual([
      [1],
      [2],
      [3],
      [4],
    ]);
    socket.destroy();
  });

  it('finishes a split Close from a reentrant write without accepting the next message', async () => {
    const close = encodeTestFrame(0x8, Buffer.from([3, 232]), { masked });
    const batch = RiftyBuffer.concat([binary(Buffer.of(1)), close.subarray(0, -1)]);
    const { socket, bridge, closed } = open(() => {
      batch.fill(0);
      socket.write(Buffer.concat([close.subarray(-1), binary(Buffer.of(2))]));
    });
    socket.write(batch);
    WebSocketUpgradeSocket.receiveClose(socket, 1000);
    socket.resume();
    expect(await closed).toBe(false);
    expect(bridge).toMatchObject([{ type: 'msg' }, { type: 'close', code: 1000 }]);
  });

  it('stops draining if a bridge callback destroys the socket', async () => {
    const { socket, bridge, closed } = open(() => socket.destroy());
    socket.write(Buffer.concat([binary(Buffer.of(1)), binary(Buffer.of(2))]));
    expect(await closed).toBe(false);
    expect(bridge).toMatchObject([{ type: 'msg' }, { type: 'close', code: 1006 }]);
  });

  it.each(['close', 'loss', 'end'])('releases unfinished message bytes on %s', async (terminal) => {
    const { socket, bridge } = open();
    socket.write(encodeTestFrame(0x2, Buffer.alloc(65536), { masked, fin: false }));
    const state = WebSocketUpgradeSocket.bridge(socket);
    expect(state.fragments?.size).toBe(65536);
    if (terminal === 'close') socket.write(encodeTestFrame(0x8, Buffer.alloc(0), { masked }));
    else if (terminal === 'loss') WebSocketUpgradeSocket.receiveClose(socket, 1006);
    else await new Promise<void>((resolve) => socket.end(() => resolve()));
    expect(state.fragments).toBeNull();
    expect(bridge.filter((f) => f.type === 'msg')).toEqual([]);
    socket.destroy();
  });

  it('drains a batch between two split frames without losing the tail', () => {
    const { socket, bridge } = open();
    const frames = Array.from({ length: 1024 }, (_, i) => binary(Buffer.of(i >> 8, i & 255)));
    const wire = Buffer.concat(frames);
    socket.write(wire.subarray(0, 1));
    socket.write(wire.subarray(1, -1));
    expect(bridge).toHaveLength(frames.length - 1);
    socket.write(wire.subarray(-1));
    expect(bridge.map(({ data }) => Buffer.from(data as Uint8Array).readUInt16BE())).toEqual(
      frames.map((_, i) => i),
    );
    socket.destroy();
  });

  it('rejects an oversize split length before the mask or body arrives', async () => {
    const { socket, bridge, closed } = open(undefined, 65535);
    const header = encodeTestFrame(0x2, Buffer.alloc(0), { masked, declaredLength: 65536 });
    socket.write(Buffer.concat([binary(Buffer.of(1)), header.subarray(0, 9)]));
    expect(bridge).toMatchObject([{ type: 'msg' }]);
    socket.write(header.subarray(9, 10));
    expect(await closed).toBe(true);
    expect(bridge).toMatchObject([{ type: 'msg' }, { type: 'close', code: 1009 }]);
  });
});
