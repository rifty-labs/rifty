import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { HttpServer } from '../http/server.ts';
import { createServer } from '../http/server.ts';
import type { WebSocketUpgradeSocket } from '../http/upgrade-socket.ts';
import { createServer as createNetServer } from '../net.ts';
import { BridgedWebSocket } from '../ws/bridge.ts';
import { portChannelNameForPort } from '../ws/channel.ts';
import { portName, requestSiblingRealm } from './loopback.ts';
import { bridgeCrossRealmPreview } from './preview-port.ts';
import { REALM, REALM_LOCK_PREFIX, holdPort } from './realm-life.ts';

async function listen(server: Pick<HttpServer, 'listen' | 'address'>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const { port } = server.address() as { port: number };
  return port;
}

const closed = (server: Pick<HttpServer, 'close'>): Promise<void> =>
  new Promise((resolve) => server.close(() => resolve()));

const ask = (
  port: number,
  signal = new AbortController().signal,
  method = 'GET',
  probeMs = 500,
): Promise<Response> =>
  requestSiblingRealm(
    port,
    { url: `http://localhost:${port}/`, method, headers: [], body: null, signal },
    probeMs,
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

  it('a preview answer the bridge refuses: html in a coding', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'br' }).write('x');
    });
    const port = await listen(server);
    const preview = bridgeCrossRealmPreview(port);
    const asked = { url: `http://localhost:${port}/`, method: 'GET', headers: {}, body: null };
    expect((await preview.dispatchStruct(asked)).status).toBe(502);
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
    const request = { requestId: 'r', method: 'GET', url, headers: [], body: false };
    const worker = client(portName(port), request);
    await left;
    await closed(server);
  });

  it('ends its request after an answer without a body', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(204).flushHeaders();
    });
    const port = await listen(server);
    const url = `http://localhost:${port}/`;
    const request = { requestId: 'r', method: 'GET', url, headers: [], body: false };
    const answers = new BroadcastChannel('rifty:loopback:r');
    const worker = client(portName(port), request);
    await new Promise<void>((resolve) => {
      answers.onmessage = ({ data }: MessageEvent) => data.type === 'head' && resolve();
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

/** All requests a realm has on their way to one port share its channel. */
it('a request that ends leaves the channel to those still waiting for a busy server', async () => {
  const port = 6090;
  const free = holdPort(port);
  const heard = new BroadcastChannel(portName(port));
  onTestFinished(() => {
    heard.close();
    free();
  });
  const asks: string[] = [];
  heard.onmessage = ({ data }) => {
    if ('requestId' in data) asks.push(data.requestId);
  };
  const opened = async (count: number) => {
    const signal = AbortSignal.timeout(1000);
    while (asks.length < count) await once(heard, 'message', { signal });
    expect(asks).toHaveLength(count);
  };
  const next = async (): Promise<{ probe?: string; marker?: boolean }> =>
    (await once(heard, 'message'))[0].data;
  const client = new AbortController();
  const first = ask(port, client.signal, 'GET', 20);
  await opened(1);
  const second = ask(port, undefined, 'GET', 20);
  await opened(2);
  const exchange = new BroadcastChannel(`rifty:loopback:${asks[0]}`);
  onTestFinished(() => exchange.close());
  const reset = once(exchange, 'message');
  exchange.postMessage({ type: 'accept', realm: REALM });
  let last = await next();
  while (last.probe === asks[0]) last = await next();
  expect(last.probe).toBe(asks[1]);
  client.abort(new Error('left'));
  await expect(first).rejects.toThrow('left');
  // Until it hears the accept, even an aborted request still probes.
  expect((await reset)[0].data.type).toBe('reset');

  // Same thread, one receiver queue: drain probes already posted before the reset.
  const marker = new BroadcastChannel(portName(port));
  marker.postMessage({ marker: true });
  marker.close();
  while (!(await next()).marker) {}
  for (let i = 0; i < 3; i++) expect((await next()).probe).toBe(asks[1]);

  const answer = new BroadcastChannel(`rifty:loopback:${asks[1]}`);
  answer.postMessage({ type: 'accept', realm: REALM });
  answer.postMessage({ type: 'head', status: 204, statusText: '', headers: [], body: false });
  answer.close();
  expect((await second).status).toBe(204);
});
