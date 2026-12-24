import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import type { HttpServer } from '../http/server.ts';
import { createServer } from '../http/server.ts';
import type { WebSocketUpgradeSocket } from '../http/upgrade-socket.ts';
import { createServer as createNetServer } from '../net.ts';
import { dispatchToPort } from '../registry.ts';
import { BridgedWebSocket } from '../ws/bridge.ts';
import { channelNameFor, portChannelNameForPort } from '../ws/channel.ts';
import { requestSiblingRealm } from './loopback.ts';
import {
  bridgeCrossRealmPreview,
  previewPortChannelUrl,
  serveCrossRealmPreview,
} from './preview-port.ts';
import { REALM_LOCK_PREFIX } from './realm-life.ts';

const teardowns: Array<() => void> = [];
afterEach(() => {
  for (const teardown of teardowns.splice(0)) teardown();
});

async function listen(server: Pick<HttpServer, 'listen' | 'address'>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const { port } = server.address() as { port: number };
  teardowns.push(serveCrossRealmPreview(port, (request) => dispatchToPort(port, request)));
  return port;
}

const closed = (server: Pick<HttpServer, 'close'>): Promise<void> =>
  new Promise((resolve) => server.close(() => resolve()));

const ask = (
  port: number,
  signal = new AbortController().signal,
  method = 'GET',
): Promise<Response> =>
  requestSiblingRealm(
    port,
    { url: `http://localhost:${port}/`, method, headers: [], body: null, signal },
    500,
    new Error('refused'),
  );

/** An endless answer; `left` resolves once its response closed. */
function endless(type: string): { server: HttpServer; left: Promise<void> } {
  let gone = (): void => {};
  const left = new Promise<void>((resolve) => {
    gone = resolve;
  });
  const server = createServer((_req, res) => {
    res.on('close', gone).writeHead(200, { 'content-type': type }).write('data: 1\n\n');
  });
  return { server, left };
}

/** `server.close()` waits for every connection: one whose client left must not hold it. */
describe('a client of another realm that leaves ends its connection', () => {
  it('a reader that cancels the body', async () => {
    const { server, left } = endless('text/event-stream');
    const reader = (await ask(await listen(server))).body?.getReader();
    await reader?.read();
    // The port is given up first: its client must still be heard.
    const over = closed(server);
    for (const teardown of teardowns.splice(0)) teardown();
    await reader?.cancel();
    await left;
    await over;
  });

  it('a request given up before the answer', async () => {
    const client = new AbortController();
    let left = false;
    const server = createServer((_req, res) => {
      res.on('close', () => {
        left = true;
      });
      client.abort(new Error('given up'));
    });
    await expect(ask(await listen(server), client.signal)).rejects.toThrow('given up');
    await closed(server);
    expect(left).toBe(true);
  });

  it.each([
    ['server-sent events', { 'content-type': 'text/event-stream' }],
    ['html in a coding', { 'content-type': 'text/html', 'content-encoding': 'br' }],
    ['html in an unknown charset', { 'content-type': 'text/html; charset=nope' }],
  ])('a preview answer the bridge refuses: %s', async (_name, headers) => {
    const server = createServer((_req, res) => {
      res.writeHead(200, headers).write('x');
    });
    const port = await listen(server);
    const preview = bridgeCrossRealmPreview(port);
    teardowns.push(preview.dispose);
    expect((await preview(new Request(`http://localhost:${port}/`))).status).toBe(502);
    await closed(server);
  });

  it('a preview page that stops waiting', async () => {
    const server = createServer(() => {});
    const port = await listen(server);
    const preview = bridgeCrossRealmPreview(port, { timeoutMs: 50 });
    teardowns.push(preview.dispose);
    expect((await preview(new Request(`http://localhost:${port}/`))).status).toBe(502);
    await closed(server);
  });

  it.each([
    ['HEAD', 200],
    ['GET', 204],
  ])('a %s %i whose answer the program has not ended', async (method, status) => {
    const client = new AbortController();
    const server = createServer((_req, res) => {
      res.writeHead(status).flushHeaders();
    });
    const port = await listen(server);
    expect((await ask(port, client.signal, method)).status).toBe(status);
    const over = closed(server);
    client.abort();
    await over;
  });

  it('a client of a net.Server', async () => {
    const client = new AbortController();
    const server = createNetServer((socket) => {
      socket.on('data', () => client.abort(new Error('given up')));
    });
    await expect(ask(await listen(server as never), client.signal)).rejects.toThrow('given up');
    await closed(server as never);
  });
});

/** Resolves once a server has seen its upgraded client's end. */
function upgradeEnds(server: HttpServer, upgraded: () => void = () => {}): Promise<void> {
  return new Promise((resolve) => {
    server.on('upgrade', (_req, peer) => {
      const socket = peer as WebSocketUpgradeSocket;
      socket.on('end', () => {
        socket.end();
        resolve();
      });
      socket.resume();
      upgraded();
    });
  });
}

/** A process or page that is killed sends no frame: its realm's lock goes. */
describe('a client whose realm dies', () => {
  /** Holds its realm's lock and sends one frame. */
  function client(name: string, frame: object): Worker {
    const realm = `dead-${Math.random()}`;
    return new Worker(
      `const { name, frame, lock } = require('node:worker_threads').workerData;
       const channel = new BroadcastChannel(name);
       setInterval(() => {}, 1000);
       navigator.locks.request(lock, () => {
         channel.postMessage(frame);
         return new Promise(() => {});
       });`,
      {
        eval: true,
        workerData: { name, frame: { ...frame, realm }, lock: REALM_LOCK_PREFIX + realm },
      },
    );
  }

  async function kill(worker: Worker): Promise<void> {
    await worker.terminate();
    // Node 24.16 grants a dead thread's lock only at the next lock request, of any name.
    await navigator.locks.request('next', () => {});
  }

  it('ends its request', async () => {
    let gone = (): void => {};
    const left = new Promise<void>((resolve) => {
      gone = resolve;
    });
    const server = createServer((_req, res) => {
      res.on('close', gone);
      void kill(worker);
    });
    const port = await listen(server);
    const url = `http://localhost:${port}/`;
    const request = {
      type: 'request',
      requestId: 'r',
      method: 'GET',
      url,
      headers: {},
      body: null,
    };
    const worker = client(channelNameFor(previewPortChannelUrl(port)), request);
    await left;
    await closed(server);
  });

  it('ends its request after an answer without a body', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(204).flushHeaders();
    });
    const port = await listen(server);
    const url = `http://localhost:${port}/`;
    const name = channelNameFor(previewPortChannelUrl(port));
    const request = {
      type: 'request',
      requestId: 'r',
      method: 'GET',
      url,
      headers: {},
      body: null,
    };
    const answers = new BroadcastChannel(name);
    const worker = client(name, request);
    await new Promise<void>((resolve) => {
      answers.onmessage = ({ data }: MessageEvent) => data.type === 'reply' && resolve();
    });
    answers.close();
    void kill(worker);
    await closed(server);
  });

  it('ends its WebSocket', async () => {
    const server = createServer();
    const ended = upgradeEnds(server, () => void kill(worker));
    const port = await listen(server);
    const url = `ws://localhost:${port}/`;
    const worker = client(portChannelNameForPort(port), { type: 'open', cid: 'c', url });
    await ended;
    await closed(server);
  });
});

it('a WebSocket client that gives up before an answer ends its upgrade', async () => {
  const server = createServer();
  const ended = upgradeEnds(server);
  const port = await listen(server);
  new BridgedWebSocket(`ws://localhost:${port}/`, { connectTimeoutMs: 100 });
  await ended;
  await closed(server);
});
