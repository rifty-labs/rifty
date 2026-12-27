/**
 * Bytes rifty sends over a BroadcastChannel are exactly their own: structured clone of a view copies
 * its whole ArrayBuffer, and a small Buffer's is the realm's 8 KiB pool slab (other Buffers' bytes).
 */
import { Buffer } from '@riftydev/io';
import { afterEach, expect, it } from 'vitest';
import { portName, serveSiblingRealms } from './cross-realm/loopback.ts';
import { WebSocketClientSocket, WebSocketUpgradeSocket } from './http/upgrade-socket.ts';
import {
  BridgedWebSocket,
  type BridgedWebSocketConnection,
  BridgedWebSocketServer,
} from './ws/bridge.ts';
import { channelNameFor } from './ws/channel.ts';
import { WebSocket, WebSocketConnection } from './ws/in-process.ts';

const teardown: (() => void)[] = [];
afterEach(() => {
  for (const t of teardown.splice(0).reverse()) t();
});

const secret = Buffer.from('neighbour-secret');
const pooled = (text: string): Buffer => {
  const b = Buffer.from(text);
  expect(b.buffer).toBe(secret.buffer);
  return b;
};

function listen(name: string): Promise<unknown>[] {
  const got: Promise<unknown>[] = [];
  const rx = new BroadcastChannel(name);
  const waiters: ((v: unknown) => void)[] = [];
  for (let i = 0; i < 8; i++) got.push(new Promise((r) => waiters.push(r)));
  let n = 0;
  rx.onmessage = (e) => waiters[n++]?.(e.data);
  teardown.push(() => rx.close());
  return got;
}

it('in-process WebSocketConnection#send over its bridge channel: the view only', async () => {
  const name = 'pooled-ws-send';
  const [first] = listen(name);
  const tx = new BroadcastChannel(name);
  teardown.push(() => tx.close());
  const conn = new WebSocketConnection();
  conn._bridgeSend = (frame) => tx.postMessage(frame);
  conn.send(pooled('hi'));
  const frame = (await first) as { data: Uint8Array };
  expect([...frame.data]).toEqual([0x68, 0x69]);
  expect(frame.data.buffer.byteLength).toBe(2);
});

/** A bridged server on `url`; resolves each client message as the server receives it (cloned off the channel). */
function bridgedServer(url: string): {
  server: BridgedWebSocketServer;
  connection: Promise<BridgedWebSocketConnection>;
  received: Promise<unknown>;
} {
  const server = new BridgedWebSocketServer(url);
  teardown.push(() => server.close());
  let receive!: (v: unknown) => void;
  const received = new Promise<unknown>((resolve) => {
    receive = resolve;
  });
  const connection = new Promise<BridgedWebSocketConnection>((resolve) =>
    server.on('connection', (...args: unknown[]) => {
      const conn = args[0] as BridgedWebSocketConnection;
      conn.on('message', (...data: unknown[]) => receive(data[0]));
      resolve(conn);
    }),
  );
  return { server, connection, received };
}

const opened = (ws: EventTarget): Promise<void> =>
  new Promise((resolve) => ws.addEventListener('open', () => resolve(), { once: true }));

it('BridgedWebSocketConnection#send (server to client): the view only', async () => {
  const url = 'ws://localhost:5293/pooled';
  const frames = listen(channelNameFor(url));
  const { connection } = bridgedServer(url);
  const client = new BridgedWebSocket(url);
  teardown.push(() => client.close());
  (await connection).send(pooled('hi'));
  const msg = (await Promise.all(frames.slice(0, 3))).find(
    (f) => (f as { type?: string }).type === 'msg',
  ) as { data: Uint8Array };
  expect([...msg.data]).toEqual([0x68, 0x69]);
  expect(msg.data.buffer.byteLength).toBe(2);
});

it('BridgedWebSocket#send (client to server): the view only', async () => {
  const url = 'ws://localhost:5294/pooled';
  const { received } = bridgedServer(url);
  const client = new BridgedWebSocket(url);
  teardown.push(() => client.close());
  await opened(client);
  client.send(pooled('hi'));
  const data = (await received) as Uint8Array;
  expect([...data]).toEqual([0x68, 0x69]);
  expect(data.buffer.byteLength).toBe(2);
});

it('in-process WebSocket#send over a bridge to another realm: the view only', async () => {
  const url = 'ws://localhost:5295/pooled';
  const { received } = bridgedServer(url);
  const client = new WebSocket(url);
  teardown.push(() => client.close());
  await opened(client);
  client.send(pooled('hi'));
  const data = (await received) as Uint8Array;
  expect([...data]).toEqual([0x68, 0x69]);
  expect(data.buffer.byteLength).toBe(2);
});

it('a WebSocket frame payload rifty parses is its own store, never the pool', () => {
  const up = new WebSocketUpgradeSocket({
    cid: 'u',
    url: 'ws://x/',
    protocols: [],
    sendBridgeFrame: () => {},
  });
  const wire: Buffer[] = [];
  up.on('data', (d) => wire.push(d as Buffer));
  WebSocketUpgradeSocket.receive(up, new Uint8Array([1, 2, 3]));
  let data: Uint8Array | undefined;
  const client = new WebSocketClientSocket({
    cid: 'c',
    sendBridgeFrame: (f) => {
      if (f.type === 'msg') data = f.data as Uint8Array;
    },
  });
  for (const f of wire) client.write(f);
  expect([...(data ?? [])]).toEqual([1, 2, 3]);
  expect(data?.buffer.byteLength).toBe(3);
});

it('a chunk of an answer to another realm crosses as its own bytes', async () => {
  const frames = listen('rifty:loopback:pooled');
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(pooled('ok'));
      c.close();
    },
  });
  teardown.push(serveSiblingRealms(5291, async () => new Response(body)));
  const client = new BroadcastChannel(portName(5291));
  teardown.push(() => client.close());
  const url = 'http://localhost:5291/';
  client.postMessage({ requestId: 'pooled', url, method: 'GET', headers: [], body: false });
  const [, , chunk] = (await Promise.all(frames.slice(0, 3))) as { data: Uint8Array }[];
  expect([...(chunk?.data ?? [])]).toEqual([0x6f, 0x6b]);
  expect(chunk?.data.buffer.byteLength).toBe(2);
});
