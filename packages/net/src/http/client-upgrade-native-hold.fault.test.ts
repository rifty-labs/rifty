/**
 * The client's end of an upgrade to a server outside, over the host's `WebSocket` (Node 24's here): what
 * holds its process and what is left of it once it is gone (C34). The npm `ws` server on this host's
 * non-loopback address; the order of events is its hold, not a clock.
 */
import { type EventEmitter, once } from 'node:events';
import { type IncomingMessage as NodeRequest, createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { Duplex } from 'node:stream';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { openHandles, portsHoldLoop } from '../registry.ts';
import http from './index.ts';

interface Peer {
  readonly _socket: Duplex;
  close(code: number, reason: string): void;
  terminate(): void;
}
interface Wss {
  handleUpgrade(req: NodeRequest, socket: Duplex, head: Buffer, done: (peer: Peer) => void): void;
  readonly clients: Set<Peer>;
  close(done: () => void): void;
}
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: { noServer: true }) => Wss;
};
interface Upgraded extends EventEmitter {
  ref(): this;
  unref(): this;
  end(data?: Uint8Array): this;
  destroy(error?: Error): this;
  resume(): this;
}

const server = createServer();
const wss = new WebSocketServer({ noServer: true });
/** The server's side of each connection, in order: the peer, or the socket of an unanswered upgrade. */
const arrived: ((side: { peer?: Peer; socket: Duplex }) => void)[] = [];
const sides: { peer?: Peer; socket: Duplex }[] = [];
let answer = true;
let host = '';
let port = 0;
beforeAll(async () => {
  host =
    Object.values(networkInterfaces())
      .flat()
      .find((info) => info?.family === 'IPv4' && !info.internal)?.address ?? '';
  if (host === '') throw new Error('no non-loopback IPv4 interface');
  server.on('upgrade', (req: NodeRequest, socket: Duplex, head: Buffer) => {
    const came = (side: { peer?: Peer; socket: Duplex }) => {
      const next = arrived.shift();
      if (next) next(side);
      else sides.push(side);
    };
    if (!answer) return came({ socket });
    wss.handleUpgrade(req, socket, head, (peer) => came({ peer, socket: peer._socket }));
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  port = (server.address() as AddressInfo).port;
});
afterEach(() => {
  answer = true;
  for (const peer of wss.clients) peer.terminate();
});
afterAll(async () => {
  await new Promise<void>((resolve) => wss.close(() => resolve()));
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const arrival = (): Promise<{ peer?: Peer; socket: Duplex }> => {
  const side = sides.shift();
  return side ? Promise.resolve(side) : new Promise((resolve) => arrived.push(resolve));
};

function dial(): ReturnType<typeof http.request> {
  return http.request({
    host,
    port,
    path: '/',
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    },
  });
}

/** An upgraded socket, the server's side of it, and the handles open before it. */
async function open(): Promise<{ socket: Upgraded; peer: Peer; before: Set<unknown> }> {
  const before = new Set(openHandles());
  const req = dial();
  const upgraded = once(req, 'upgrade') as Promise<[unknown, Upgraded]>;
  req.end();
  const [[, socket], side] = await Promise.all([upgraded, arrival()]);
  // Node 24's `WebSocket` tells an error for a connection gone without its Close: not this test's.
  socket.on('error', () => {});
  return { socket, peer: side.peer as Peer, before };
}

/** Not `once()`: that rejects at an `'error'`, which Node 24's `WebSocket` tells of one gone without a Close. */
const closing = (socket: Upgraded) => new Promise<void>((resolve) => socket.once('close', resolve));

const added = (before: Set<unknown>) => openHandles().filter((handle) => !before.has(handle));

it('an open one holds the process; unref() and ref() toggle that', async () => {
  const { socket, peer, before } = await open();
  expect(portsHoldLoop(before)).toBe(true);
  socket.unref();
  expect(portsHoldLoop(before)).toBe(false);
  socket.ref();
  expect(portsHoldLoop(before)).toBe(true);
  const closed = closing(socket);
  peer.terminate();
  await closed;
  expect(added(before)).toEqual([]);
});

it('unref()ed, closed by the server meanwhile: nothing of it is left', async () => {
  const { socket, peer, before } = await open();
  socket.unref();
  // A Close of the server, answered as the npm `ws` client does (masked, its key 0).
  socket.on('data', (data: Buffer) => {
    if ((data[0] as number) % 16 === 8)
      socket.end(Buffer.from([0x88, 0x82, 0, 0, 0, 0, 0x03, 0xe8]));
  });
  const closed = closing(socket);
  peer.close(1000, 'bye');
  await closed;
  expect(added(before)).toEqual([]);
});

// Node 24's `WebSocket` closed while connecting leaves its TCP connection open (undici 7): the server's side is not read.
it('destroy() while the server holds the handshake: nothing holds, nothing is left', async () => {
  answer = false;
  const before = new Set(openHandles());
  const req = dial();
  req.on('upgrade', () => {
    throw new Error('upgraded');
  });
  const failed = once(req, 'error') as Promise<[Error]>;
  req.end();
  const { socket: side } = await arrival();
  const closed = new Promise((resolve) => req.once('close', resolve));
  req.destroy();
  expect(portsHoldLoop(before)).toBe(false);
  expect((await failed)[0].message).toBe('socket hang up');
  await closed;
  side.destroy();
  expect(added(before)).toEqual([]);
});

it('end() twice: one close, the native socket closed, nothing left', async () => {
  const { socket, peer, before } = await open();
  const gone = once(peer._socket, 'close');
  let closes = 0;
  socket.on('close', () => closes++);
  socket.resume().end();
  socket.end();
  await closing(socket);
  await gone;
  expect(closes).toBe(1);
  expect(added(before)).toEqual([]);
});

it('destroy() of one whose server reads nothing: released at once, the native closes once it reads', async () => {
  const { socket, peer, before } = await open();
  peer._socket.pause();
  const gone = once(peer._socket, 'close');
  const closed = closing(socket);
  socket.destroy();
  expect(portsHoldLoop(before)).toBe(false);
  await closed;
  expect(added(before)).toEqual([]);
  peer._socket.resume();
  await gone;
});
