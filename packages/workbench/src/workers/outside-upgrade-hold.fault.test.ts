/**
 * The client's end of an upgrade to a server outside, over the host's `WebSocket` (Node 24's here, the
 * realm's keepalive installed as a Worker's): it holds the loop with one ref, `unref()`/`ref()` turn that
 * one, and every way it ends takes it back once, never another's (C34). The npm `ws` server on this host's
 * non-loopback address; the order of events is its hold, not a clock.
 */
import { type EventEmitter, once } from 'node:events';
import { type IncomingMessage as NodeRequest, createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { Duplex } from 'node:stream';
import { guestDied } from '@riftydev/kernel/internal';
import { http } from '@riftydev/net';
import { openProgramNet } from '@riftydev/net/internal/builtins';
import { installHostAsyncKeepalive } from '@riftydev/runtime-js';
import { activeRefs, ref, unref } from '@riftydev/runtime-js/internal';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';

interface Peer {
  readonly _socket: Duplex;
  close(code: number, reason: string): void;
  send(data: string): void;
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

const { WebSocket } = globalThis;
const own = [WebSocket.prototype, Object.getOwnPropertyDescriptors(WebSocket.prototype)] as const;
const server = createServer();
const wss = new WebSocketServer({ noServer: true });
/** The server's side of each connection, in order: the peer, or the socket of an unanswered upgrade. */
const arrived: ((side: { peer?: Peer; socket: Duplex }) => void)[] = [];
const sides: { peer?: Peer; socket: Duplex }[] = [];
let answer = true;
let host = '';
let port = 0;
beforeAll(async () => {
  // rifty's own sockets take their class from a realm's keepalive on its global (`hostWebSocket`).
  installHostAsyncKeepalive(globalThis as never);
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
// Another's ref, as a timer's: an end taken twice would take it.
beforeEach(() => ref());
afterEach(() => {
  unref();
  answer = true;
  for (const peer of wss.clients) peer.terminate();
});
afterAll(async () => {
  await new Promise<void>((resolve) => wss.close(() => resolve()));
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  globalThis.WebSocket = WebSocket;
  Object.defineProperties(own[0], own[1]);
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

/** An upgraded socket, the server's side of it, and the refs held before it. */
async function open(): Promise<{ socket: Upgraded; peer: Peer; before: number }> {
  const before = await refs();
  const req = dial();
  const upgraded = once(req, 'upgrade') as Promise<[unknown, Upgraded]>;
  req.end();
  const [[, socket], side] = await Promise.all([upgraded, arrival()]);
  // Node 24's `WebSocket` tells an error for a connection gone without its Close: not this test's.
  socket.on('error', () => {});
  return { socket, peer: side.peer as Peer, before };
}

/** The refs held once the turns queued so far are done: ticks and deferred tasks hold theirs meanwhile. */
async function refs(): Promise<number> {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
  return activeRefs();
}

/** Not `once()`: that rejects at an `'error'`. */
const closing = (socket: EventEmitter) =>
  new Promise<void>((resolve) => socket.once('close', resolve));

it('an open one holds with one ref; unref() and ref() turn that one', async () => {
  const { socket, peer, before } = await open();
  expect(await refs()).toBe(before + 1);
  socket.unref();
  socket.unref();
  expect(await refs()).toBe(before);
  socket.ref();
  socket.ref();
  expect(await refs()).toBe(before + 1);
  const closed = closing(socket);
  const gone = closing(peer._socket);
  peer.terminate();
  await Promise.all([closed, gone]);
  expect(await refs()).toBe(before);
});

it('unref()ed, closed by the server meanwhile: its end takes nothing', async () => {
  const { socket, peer, before } = await open();
  socket.unref();
  // A Close of the server, answered as the npm `ws` client does (masked, its key 0).
  socket.on('data', (data: Buffer) => {
    if ((data[0] as number) % 16 === 8)
      socket.end(Buffer.from([0x88, 0x82, 0, 0, 0, 0, 0x03, 0xe8]));
  });
  const closed = closing(socket);
  const gone = closing(peer._socket);
  peer.close(1000, 'bye');
  await Promise.all([closed, gone]);
  expect(await refs()).toBe(before);
});

// Node 24's `WebSocket` closed while connecting leaves its TCP connection open (undici 7): the server's side is not read.
it('destroy() while the server holds the handshake: no ref left', async () => {
  answer = false;
  const before = await refs();
  const req = dial();
  const failed = once(req, 'error') as Promise<[Error]>;
  req.end();
  const { socket: side } = await arrival();
  const closed = closing(req);
  req.destroy();
  expect((await failed)[0].message).toBe('socket hang up');
  await closed;
  expect(await refs()).toBe(before);
  side.destroy();
});

// The platform's `WebSocket` has no FIN (backlog net/outside-upgrade-socket-hold): Node's would end it.
it('end() twice: held, what the server sends on is read, until the server closes it', async () => {
  const { socket, peer, before } = await open();
  const gone = closing(peer._socket);
  let closes = 0;
  let read = '';
  socket.on('close', () => closes++);
  socket.on('data', (data: Buffer) => {
    read += data.toString('latin1');
  });
  const closed = closing(socket);
  socket.end();
  socket.end();
  expect(await refs()).toBe(before + 1);
  peer.send('still');
  peer.close(1000, 'bye');
  await closed;
  await gone;
  expect(read).toContain('still');
  expect(closes).toBe(1);
  expect(await refs()).toBe(before);
});

it('destroy() of one whose server reads nothing: its ref back at once, once', async () => {
  const { socket, peer, before } = await open();
  peer._socket.pause();
  const gone = closing(peer._socket);
  const closed = closing(socket);
  socket.destroy();
  socket.destroy();
  // Node's `ref()` of a destroyed socket holds nothing.
  socket.ref();
  expect(await refs()).toBe(before);
  await closed;
  peer._socket.resume();
  await gone;
  expect(await refs()).toBe(before);
});

it('the server gone without a Close: no ref left', async () => {
  const { socket, peer, before } = await open();
  const closed = closing(socket);
  const gone = closing(peer._socket);
  peer.terminate();
  await Promise.all([closed, gone]);
  socket.ref();
  expect(await refs()).toBe(before);
});

// no-COI: the next program runs in the same realm, whose count a ref left behind would hold.
it('its program ended, the server reads nothing: no ref left, nothing more told', async () => {
  const program = openProgramNet();
  const { socket, peer, before } = await open();
  let told = 0;
  socket.on('data', () => told++);
  socket.on('close', () => told++);
  peer._socket.pause();
  peer.send('late');
  // No request left open: the realm is the next program's.
  expect(program.end()).toBe(false);
  expect(await refs()).toBe(before);
  const gone = closing(peer._socket);
  peer._socket.resume();
  await gone;
  expect(await refs()).toBe(before);
  expect(told).toBe(0);
});

it('one open before a program is not that one’s: it holds and hears on past its end', async () => {
  const { socket, peer, before } = await open();
  const program = openProgramNet();
  const own = await open();
  const gone = closing(own.peer._socket);
  expect(program.end()).toBe(false);
  await gone;
  expect(await refs()).toBe(before + 1);
  const heard = once(socket, 'data');
  peer.send('on');
  expect(String((await heard)[0]).slice(-2)).toBe('on');
  const closed = closing(socket);
  socket.destroy();
  await closed;
  expect(await refs()).toBe(before);
});

// Last: a program's death is for good in its realm, which goes on for its live descendants (ADR-0651).
it('its program dead, the server reads nothing: no ref left', async () => {
  const { peer, before } = await open();
  peer._socket.pause();
  const gone = closing(peer._socket);
  guestDied();
  expect(await refs()).toBe(before);
  peer._socket.resume();
  await gone;
  expect(await refs()).toBe(before);
});
