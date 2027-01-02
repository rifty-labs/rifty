/** A page loses what comes over a `BroadcastChannel` in a debugger's pause: how often does its request run? */
import { once } from 'node:events';
import { createPortTable, realmRecord, takePort } from '@riftydev/io';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createServer } from '../http/server.ts';
import net from '../net.ts';
import { openHandles, portsHoldLoop } from '../port-registrations.ts';
import {
  askSiblingRealm,
  exchangeName,
  openBacklog,
  portName,
  postOnce,
  requestSiblingRealm,
  serveSiblingRealms,
} from './loopback.ts';
import { knockAtPort } from './port-knock.ts';
import { bridgeCrossRealmPreview } from './preview-port.ts';
import { REALM_LOCK_PREFIX, holdPort } from './realm-life.ts';

const TABLE = Symbol.for('rifty.host.port-table.v1');
afterEach(() => Reflect.deleteProperty(realmRecord, TABLE));

let port = 19_400;
/** A server whose answer is in parts; its frames of these types are lost, `times` each. */
const serve = async (lost: string[], times = 1) => {
  const { postMessage } = BroadcastChannel.prototype;
  const left = lost.flatMap((type) => Array(times).fill(type) as string[]);
  const spy = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
  onTestFinished(() => spy.mockRestore());
  let head = false;
  spy.mockImplementation(function (this: BroadcastChannel, frame) {
    const { type } = Object(frame) as { type?: string };
    if (type === 'head') head = true;
    // The client sends chunks and an end of its own, before that.
    const at = head || type === 'accept' ? left.indexOf(String(type)) : -1;
    if (at < 0) postMessage.call(this, frame);
    else left.splice(at, 1);
  });
  const ran: string[] = [];
  const server = createServer((req, res) => {
    ran.push(String(req.method));
    head = false;
    req.on('end', () => setTimeout(() => res.end('done'), 20)).resume();
  });
  server.listen(++port);
  onTestFinished(() => void server.close());
  await once(server as never, 'listening');
  return { port, ran };
};
const ask = (to: number, method: string, table: boolean, request = requestSiblingRealm) =>
  request(
    to,
    {
      url: `http://localhost:${to}/`,
      method,
      headers: [],
      body: method === 'POST' ? new Response('x').body : null,
      signal: new AbortController().signal,
    },
    30,
    new Error('refused'),
    table,
  ).then(
    async (response) => `${response.status} ${await response.text()}`,
    ({ message, code }) => `${message}, ${code}`,
  );
const HUNG_UP = 'socket hang up, ECONNRESET';

for (const table of [true, false])
  for (const method of ['POST', 'GET'])
    it.each([
      // It still runs: the client hears of it again.
      [['accept'], '200 done'],
      [['head'], HUNG_UP],
      [['accept', 'head'], HUNG_UP],
      // Its end is not the end of an answer.
      [['head', 'chunk'], HUNG_UP],
      [['accept', 'head', 'chunk', 'end'], HUNG_UP],
    ])(`a program's ${method}, table: ${table}, without its %j runs once`, async (lost, said) => {
      if (table) createPortTable();
      const server = await serve(lost);
      expect(await ask(server.port, method, table)).toBe(said);
      expect(server.ran).toEqual([method]);
    });

it('a head behind an interim one is lost: the client that heard that one still asks', async () => {
  createPortTable();
  const { postMessage } = BroadcastChannel.prototype;
  const spy = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
  onTestFinished(() => spy.mockRestore());
  spy.mockImplementation(function (this: BroadcastChannel, frame) {
    if (Object(frame).status !== 200) postMessage.call(this, frame);
  });
  const ran = vi.fn();
  const server = createServer((_req, res) => {
    ran();
    res.writeEarlyHints({ link: '</a.css>; rel=preload' });
    setTimeout(() => res.end(), 50);
  });
  server.listen(++port);
  onTestFinished(() => void server.close());
  await once(server as never, 'listening');
  const heard: number[] = [];
  const answer = askSiblingRealm(
    port,
    {
      url: `http://localhost:${port}/`,
      target: '/',
      method: 'GET',
      headers: [['Host', `localhost:${port}`]],
      body: null,
      signal: new AbortController().signal,
      interim: ({ status }) => heard.push(status),
    },
    30,
    new Error('refused'),
  );
  await expect(answer).rejects.toMatchObject({ message: 'socket hang up', code: 'ECONNRESET' });
  expect(heard).toEqual([103]);
  expect(ran).toHaveBeenCalledTimes(1);
});

const ALL = ['accept', 'head', 'chunk', 'end'];
it.each([
  ['GET', 1, 200, ['GET', 'GET']],
  ['HEAD', 1, 200, ['HEAD', 'HEAD']],
  ['GET', 2, 502, ['GET', 'GET']],
  ['POST', 1, 502, ['POST']],
  ['PUT', 1, 502, ['PUT']],
  ['DELETE', 1, 502, ['DELETE']],
])("a page's %s whose answer is lost %i times: %i, runs %j", async (method, times, status, ran) => {
  createPortTable();
  const server = await serve(ALL, times);
  const bridge = bridgeCrossRealmPreview(server.port);
  onTestFinished(() => bridge.dispose());
  const url = `http://localhost:${server.port}/`;
  const body = method === 'GET' || method === 'HEAD' ? null : new TextEncoder().encode('x');
  const answer = await bridge.dispatchStruct({ url, method, headers: {}, body });
  expect(answer.status).toBe(status);
  await answer.text();
  expect(server.ran).toEqual(ran);
});

it('a page loaded again and one of another tab have counts of their own', async () => {
  createPortTable();
  const pages = [];
  for (let i = 0; i < 3; i++) {
    vi.resetModules();
    pages.push((await import('./loopback.ts')).requestSiblingRealm);
  }
  const [old, next, other] = pages as [
    typeof requestSiblingRealm,
    ...(typeof requestSiblingRealm)[],
  ];
  const before = await serve([]);
  // The first one is far ahead.
  for (let i = 0; i < 5; i++) await ask(before.port, 'GET', true, old);
  const server = await serve(['accept', 'head', 'chunk', 'end']);
  expect(await ask(server.port, 'POST', true, old)).toBe(HUNG_UP);
  expect(await ask(server.port, 'POST', true, next)).toBe('200 done');
  expect(await ask(server.port, 'POST', true, other)).toBe('200 done');
  expect(server.ran).toHaveLength(3);
});

/** A client's frames by hand, from a realm that lives until `die`. */
const client = async (to: number, realm: string) => {
  const channel = new BroadcastChannel(portName(to));
  let die!: () => void;
  const dead = new Promise<void>((resolve) => {
    die = resolve;
  });
  let over: Promise<unknown> | undefined;
  await new Promise<void>((resolve) => {
    over = navigator.locks.request(REALM_LOCK_PREFIX + realm, () => {
      resolve();
      return dead;
    });
  });
  onTestFinished(() => {
    die();
    channel.close();
  });
  return {
    post: (frame: object) => channel.postMessage({ realm, ...frame }),
    die: async () => {
      die();
      await over;
    },
    async asks(id: string, sent: number): Promise<string> {
      const answers = new BroadcastChannel(exchangeName(id));
      const said = once(answers as never, 'message');
      channel.postMessage({ probe: id, realm, sent });
      const [{ data }] = await said;
      answers.close();
      return data.type;
    },
  };
};
const request = (to: number, requestId: string, sent: number) => ({
  requestId,
  url: `http://localhost:${to}/`,
  method: 'POST',
  headers: [],
  body: false,
  sent,
});

it('what it sent before the server listened is unseen, all behind that is not', async () => {
  let ran = 0;
  const to = ++port;
  onTestFinished(serveSiblingRealms(to, () => new Response(`${++ran}`)));
  const page = await client(to, 'page');
  expect(await page.asks('a', 3)).toBe('unseen');
  page.post(request(to, 'c', 5));
  await vi.waitFor(() => expect(ran).toBe(1));
  // Sent again it has a number of its own: `b`, older than that, is unseen as before.
  page.post(request(to, 'a', 6));
  await vi.waitFor(() => expect(ran).toBe(2));
  expect(await page.asks('b', 4)).toBe('unseen');
  expect(await page.asks('a', 6)).toBe('answered');
  expect(await page.asks('c', 5)).toBe('answered');
});

it('the count of a client goes with its realm', async () => {
  let ran = 0;
  const to = ++port;
  onTestFinished(serveSiblingRealms(to, () => new Response(`${++ran}`)));
  const gone = await client(to, 'gone');
  gone.post(request(to, 'one', 1));
  await vi.waitFor(() => expect(ran).toBe(1));
  expect(await gone.asks('one', 1)).toBe('answered');
  await gone.die();
  const next = await client(to, 'next');
  next.post(request(to, 'two', 1));
  await vi.waitFor(async () => expect(await gone.asks('one', 1)).toBe('unseen'));
  expect(await next.asks('two', 1)).toBe('answered');
});

it.each([
  ['a waiting', false],
  ['an early', true],
])('%s socket whose `accept` is lost is let in once, and closed at both ends', async (_, early) => {
  createPortTable();
  const taken: { readonly destroyed: boolean }[] = [];
  const server = net.createServer((socket) => void taken.push(socket.resume())).listen(++port);
  onTestFinished(() => void server.close());
  await once(server as never, 'listening');
  let dial = net;
  if (early) {
    // Another realm: its client is connected before its server answers.
    vi.resetModules();
    dial = (await import('../net.ts')).default;
    await (await import('./realm-life.ts')).holdRealm();
  }
  const { postMessage } = BroadcastChannel.prototype;
  const spy = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
  onTestFinished(() => spy.mockRestore());
  let lost = false;
  spy.mockImplementation(function (this: BroadcastChannel, frame) {
    if (!lost && Object(frame).accept) lost = true;
    else postMessage.call(this, frame);
  });
  const [error] = await once(dial.connect(port).resume() as never, 'error');
  expect([lost, error.code]).toEqual([true, 'ECONNRESET']);
  await vi.waitFor(() => expect(taken.map(({ destroyed }) => destroyed)).toEqual([true]));
});

it('a program that asks through a bridge of its page repeats nothing', async () => {
  createPortTable();
  const server = await serve(['head']);
  const bridge = bridgeCrossRealmPreview(server.port);
  onTestFinished(() => bridge.dispose());
  const answer = await bridge(new Request(`http://localhost:${server.port}/`));
  expect([answer.status, server.ran]).toEqual([502, ['GET']]);
});

it('an `accept` said again gives an upload no more room', async () => {
  createPortTable();
  takePort(++port);
  const to = port;
  onTestFinished(serveSiblingRealms(to, () => new Promise<Response>(() => {})));
  const seen = new BroadcastChannel(portName(to));
  onTestFinished(() => seen.close());
  const asked = once(seen as never, 'message');
  let pulled = 0;
  const gaveUp = new AbortController();
  const answer = requestSiblingRealm(
    to,
    {
      url: `http://localhost:${to}/`,
      method: 'POST',
      headers: [],
      body: new ReadableStream({
        pull(controller) {
          pulled += 65_536;
          controller.enqueue(new Uint8Array(65_536));
        },
      }),
      signal: gaveUp.signal,
    },
    20,
    new Error('refused'),
  );
  const [{ data }] = await asked;
  const channel = new BroadcastChannel(exchangeName(data.requestId));
  onTestFinished(() => channel.close());
  let accepts = 0;
  channel.onmessage = ({ data: { type } }) => {
    if (type === 'accept') accepts++;
  };
  await vi.waitFor(() => expect(accepts).toBeGreaterThan(5));
  // One window, and what is on its way into it.
  expect(pulled).toBeLessThan(3 * 1024 * 1024);
  gaveUp.abort(new Error('enough'));
  await expect(answer).rejects.toThrow('enough');
});

it('a request nobody heard runs beside a later one that was', async () => {
  createPortTable();
  takePort(++port);
  const to = port;
  const early = ask(to, 'POST', true);
  // Its frame came to a channel nobody had opened.
  const beside = new BroadcastChannel(portName(to));
  await once(beside as never, 'message');
  beside.close();
  const ran: string[] = [];
  onTestFinished(
    serveSiblingRealms(to, async (request) => {
      ran.push(await request.text());
      return new Response('done');
    }),
  );
  expect(await ask(to, 'POST', true)).toBe('200 done');
  expect(await early).toBe('200 done');
  expect(ran).toEqual(['x', 'x']);
});

it("a page's GET a server hangs up on is not repeated", async () => {
  createPortTable();
  const ran = vi.fn();
  const server = createServer((req) => {
    ran();
    req.socket.destroy();
  });
  server.listen(++port);
  onTestFinished(() => void server.close());
  const bridge = bridgeCrossRealmPreview(port);
  onTestFinished(() => bridge.dispose());
  const url = `http://localhost:${port}/`;
  const answer = await bridge.dispatchStruct({ url, method: 'GET', headers: {}, body: null });
  expect([answer.status, await answer.text()]).toEqual([502, 'socket hang up']);
  expect(ran).toHaveBeenCalledTimes(1);
});

it('a socket told that its server had heard it is reset, and knocks no more', async () => {
  createPortTable();
  takePort(++port, 'bytes');
  const knocks: string[] = [];
  const server = new BroadcastChannel(portName(port));
  onTestFinished(() => server.close());
  server.onmessage = ({ data: { connection } }) => {
    if (connection === undefined) return;
    knocks.push(connection);
    postOnce(connection, { type: 'answered' });
  };
  const [error] = await once(net.connect(port) as never, 'error');
  expect(error).toMatchObject({ code: 'ECONNRESET' });
  expect(knocks).toHaveLength(1);
});

/** Drops the frames `lost` tells of, from now on. */
const drop = (lost: (frame: Record<string, unknown>) => boolean) => {
  const { postMessage } = BroadcastChannel.prototype;
  const spy = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
  onTestFinished(() => spy.mockRestore());
  spy.mockImplementation(function (this: BroadcastChannel, frame) {
    if (!lost(Object(frame))) postMessage.call(this, frame);
  });
};
const send = (
  to: number,
  method = 'GET',
  signal = new AbortController().signal,
  table = true,
  probeMs = 30,
) =>
  requestSiblingRealm(
    to,
    {
      url: `http://localhost:${to}/`,
      method,
      headers: [],
      body: method === 'POST' ? new Response('x'.repeat(200_000)).body : null,
      signal,
    },
    probeMs,
    new Error('refused'),
    table,
  );

it.each([true, false])(
  'an answer that begins before the upload is read, its `accept` lost: table %s',
  async (table) => {
    if (table) createPortTable();
    const server = createServer((req, res) => {
      res.flushHeaders();
      req.pipe(res);
    });
    server.listen(++port);
    onTestFinished(() => void server.close());
    await once(server as never, 'listening');
    drop(({ type }) => type === 'accept');
    const answer = await send(port, 'POST', undefined, table);
    expect((await answer.text()).length).toBe(200_000);
  },
);

it('a stream whose `accept` was lost ends as its client leaves, and as its server dies', async () => {
  const to = ++port;
  // A server's realm by hand: it has the port, answers, and dies.
  const server = await client(to, 'server');
  onTestFinished(holdPort(to));
  const ports = new BroadcastChannel(portName(to));
  onTestFinished(() => ports.close());
  const resets: string[] = [];
  ports.onmessage = ({ data: { requestId } }) => {
    if (!requestId) return;
    const channel = new BroadcastChannel(exchangeName(requestId));
    onTestFinished(() => channel.close());
    channel.onmessage = ({ data: { type } }) => type === 'reset' && resets.push(requestId);
    const head = { status: 200, statusText: 'OK', headers: [], body: true };
    channel.postMessage({ type: 'head', realm: 'server', ...head });
  };
  const leaves = new AbortController();
  const left = (await send(to, 'GET', leaves.signal, false)).text();
  leaves.abort(new Error('left'));
  await expect(left).rejects.toThrow('left');
  await vi.waitFor(() => expect(resets).toHaveLength(1));
  const stream = (await send(to, 'GET', undefined, false)).text();
  await server.die();
  await expect(stream).rejects.toMatchObject({ code: 'ECONNRESET' });
});

it('a stream without its head is over for both, though its body still runs', async () => {
  createPortTable();
  takePort(++port);
  const cancelled = vi.fn();
  onTestFinished(
    serveSiblingRealms(port, () => new Response(new ReadableStream({ cancel: cancelled }))),
  );
  drop(({ type }) => type === 'head');
  await expect(send(port)).rejects.toThrow('socket hang up');
  await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
});

it('a handler that failed, and nobody heard it', async () => {
  createPortTable();
  takePort(++port);
  onTestFinished(serveSiblingRealms(port, () => Promise.reject(new Error('failed'))));
  drop(({ type }) => type === 'reset');
  await expect(send(port)).rejects.toThrow('socket hang up');
});

it('a request asked for before its server opened the port is asked about like any other', async () => {
  const to = ++port;
  onTestFinished(holdPort(to)); // Its owner has the lock: a free port refuses at once (ADR-0180).
  const { settled } = openBacklog(to, () => {});
  // The next owner says `again`, and is waited for 100 ms.
  const answer = send(to, 'POST', undefined, false, 300);
  answer.catch(() => {});
  const beside = new BroadcastChannel(portName(to));
  onTestFinished(() => beside.close());
  await once(beside as never, 'message');
  settled();
  drop(({ type, status }) => type === 'head' && status === 200);
  onTestFinished(serveSiblingRealms(to, () => new Response(null)));
  await expect(answer).rejects.toThrow('socket hang up');
});

it('a client that has its head leaves the port alone', async () => {
  createPortTable();
  const server = await serve([]);
  const close = vi.spyOn(BroadcastChannel.prototype, 'close');
  onTestFinished(() => close.mockRestore());
  const answer = await send(server.port);
  const closed = close.mock.contexts.map((channel) => (channel as BroadcastChannel).name);
  expect(closed).toContain(portName(server.port));
  await answer.text();
});

it('a client that has not sent yet asks nobody', async () => {
  const heard: unknown[] = [];
  const server = new BroadcastChannel(portName(++port));
  onTestFinished(() => server.close());
  server.onmessage = ({ data }) => heard.push(data.probe ?? data.requestId);
  const frame = { requestId: 'late', realm: 'r', url: '', method: 'GET', headers: [], body: false };
  const knock = knockAtPort(
    port,
    'late',
    frame,
    () => true,
    () => {},
  );
  onTestFinished(() => knock.stop());
  await knock.ask();
  knock.send();
  await vi.waitFor(() => expect(heard).toEqual(['late']));
  await knock.ask();
  await vi.waitFor(() => expect(heard).toHaveLength(2));
});

it('a stream of a server that closed meanwhile is over at its first piece without the head', async () => {
  createPortTable();
  takePort(++port);
  const cancelled = vi.fn();
  const pull = (controller: ReadableStreamDefaultController) =>
    controller.enqueue(new Uint8Array(65_536));
  const stop = serveSiblingRealms(port, () => {
    stop();
    return new Response(new ReadableStream({ pull, cancel: cancelled }));
  });
  drop(({ type }) => type === 'head');
  await expect(send(port)).rejects.toThrow('socket hang up');
  await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
});

it('an interim head tells whose the request is: its upload goes on without an `accept`', async () => {
  createPortTable();
  const server = createServer((req, res) => {
    res.writeEarlyHints({ link: '</a.css>; rel=preload' });
    req.pipe(res);
  });
  server.listen(++port);
  onTestFinished(() => void server.close());
  await once(server as never, 'listening');
  drop(({ type }) => type === 'accept');
  const heard: number[] = [];
  const answer = await askSiblingRealm(
    port,
    {
      url: `http://localhost:${port}/`,
      target: '/',
      method: 'POST',
      headers: [
        ['Host', `localhost:${port}`],
        ['Transfer-Encoding', 'chunked'],
      ],
      body: new Response('x'.repeat(200_000)).body,
      signal: new AbortController().signal,
      interim: ({ status }) => heard.push(status),
    },
    30,
    new Error('refused'),
  );
  expect(heard).toEqual([103]);
  expect((await new Response(answer.body as ReadableStream).text()).length).toBe(200_000);
});

it.each([
  ['with a body', false, 'end'],
  ['without a body', true, 'head'],
])(
  'a closing server holds its loop until the client receives an answer %s, while server.close() finishes at once',
  async (_, empty, heldType) => {
    createPortTable();
    const before = new Set(openHandles());
    const { postMessage } = BroadcastChannel.prototype;
    const held: (() => void)[] = [];
    const spy = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
    onTestFinished(() => spy.mockRestore());
    spy.mockImplementation(function (this: BroadcastChannel, frame) {
      if (Object(frame).type === heldType) {
        held.push(() => postMessage.call(this, frame));
        return;
      }
      postMessage.call(this, frame);
    });
    let closed = false;
    const server = createServer((_req, res) => {
      server.close(() => {
        closed = true;
      });
      if (empty) res.writeHead(204).end();
      else res.end('delivered');
    });
    server.listen(++port);
    onTestFinished(() => void server.close());
    await once(server as never, 'listening');

    const response = send(port);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await vi.waitFor(() => expect(closed).toBe(true));
    // The answer is still in flight on BroadcastChannel: the server process stays alive.
    expect(portsHoldLoop(before)).toBe(true);

    // Deliver the held frame to the client; its `received` ack releases the server's loop hold.
    for (const flush of held.splice(0)) flush();
    const res = await response;
    expect(res.status).toBe(empty ? 204 : 200);
    expect(await res.text()).toBe(empty ? '' : 'delivered');
    await vi.waitFor(() => expect(portsHoldLoop(before)).toBe(false));
  },
);

it('an unreading client still acknowledges receipt so a closing server never hangs (ADR-0644)', async () => {
  createPortTable();
  const before = new Set(openHandles());
  const frames: string[] = [];
  const { postMessage } = BroadcastChannel.prototype;
  const spy = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
  onTestFinished(() => spy.mockRestore());
  spy.mockImplementation(function (this: BroadcastChannel, frame) {
    const { type } = Object(frame) as { type?: string };
    if (type) frames.push(type);
    postMessage.call(this, frame);
  });
  let closed = false;
  const server = createServer((_req, res) => {
    server.close(() => {
      closed = true;
    });
    res.end('unread-body');
  });
  server.listen(++port);
  onTestFinished(() => void server.close());
  await once(server as never, 'listening');

  // Client receives Response but NEVER reads or cancels its body.
  const response = await send(port);
  expect(response.status).toBe(200);
  await vi.waitFor(() => expect(closed).toBe(true));
  await vi.waitFor(() => expect(portsHoldLoop(before)).toBe(false));
  expect(frames).toContain('received');
});

it('a client that cancels while `end` is still in flight releases `delivered()` immediately via reset', async () => {
  createPortTable();
  const before = new Set(openHandles());
  const { postMessage } = BroadcastChannel.prototype;
  const held: (() => void)[] = [];
  const spy = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
  onTestFinished(() => spy.mockRestore());
  spy.mockImplementation(function (this: BroadcastChannel, frame) {
    if (Object(frame).type === 'end') {
      held.push(() => postMessage.call(this, frame));
      return;
    }
    postMessage.call(this, frame);
  });
  let closed = false;
  const server = createServer((_req, res) => {
    server.close(() => {
      closed = true;
    });
    res.end('part-1');
  });
  server.listen(++port);
  onTestFinished(() => void server.close());
  await once(server as never, 'listening');

  const response = await send(port);
  await vi.waitFor(() => expect(held).toHaveLength(1));
  await vi.waitFor(() => expect(closed).toBe(true));
  expect(portsHoldLoop(before)).toBe(true);
  await response.body?.cancel();
  await vi.waitFor(() => expect(portsHoldLoop(before)).toBe(false));
});

it('a net.Server that closes before replying still holds its loop until the framed reply is acknowledged', async () => {
  createPortTable();
  const before = new Set(openHandles());
  const { postMessage } = BroadcastChannel.prototype;
  const held: (() => void)[] = [];
  const spy = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
  onTestFinished(() => spy.mockRestore());
  spy.mockImplementation(function (this: BroadcastChannel, frame) {
    if (Object(frame).type === 'end') {
      held.push(() => postMessage.call(this, frame));
      return;
    }
    postMessage.call(this, frame);
  });
  let closed = false;
  let reply: (() => void) | undefined;
  const server = net.createServer((socket) => {
    server.close(() => {
      closed = true;
    });
    reply = () => {
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nnet');
    };
  });
  server.listen(++port);
  onTestFinished(() => void server.close());
  await once(server as never, 'listening');

  const response = send(port);
  await vi.waitFor(() => expect(closed).toBe(true));
  // Before the raw socket replies, ADR-0644 §2 does not hold the loop on `net.Server.close()`.
  expect(portsHoldLoop(before)).toBe(false);
  // Once the reply is produced and in flight, the delivery hold keeps the loop alive until acked.
  reply?.();
  await vi.waitFor(() => expect(held).toHaveLength(1));
  expect(portsHoldLoop(before)).toBe(true);

  for (const flush of held.splice(0)) flush();
  const res = await response;
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('net');
  await vi.waitFor(() => expect(portsHoldLoop(before)).toBe(false));
});

it.each(['received', 'end'])(
  'a dropped `%s` frame never hangs the server loop hold forever',
  async (dropped) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    createPortTable();
    const before = new Set(openHandles());
    const server = createServer((_req, res) => {
      server.close();
      res.end('done');
    });
    server.listen(++port);
    onTestFinished(() => void server.close());
    await once(server as never, 'listening');
    drop(({ type }) => type === dropped);

    const response = await send(port);
    if (dropped === 'end') onTestFinished(() => void response.body?.cancel());
    if (dropped === 'received') expect(await response.text()).toBe('done');
    else expect(response.status).toBe(200);
    expect(portsHoldLoop(before)).toBe(true);

    await vi.advanceTimersByTimeAsync(1_999);
    expect(portsHoldLoop(before)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(portsHoldLoop(before)).toBe(false));
  },
);

it('a peer whose realm dies before acknowledging releases the server loop hold via onRealmDeath', async () => {
  createPortTable();
  const before = new Set(openHandles());
  const to = ++port;
  let closed = false;
  const server = createServer((_req, res) => {
    server.close(() => {
      closed = true;
    });
    res.end('done');
  });
  server.listen(to);
  onTestFinished(() => void server.close());
  await once(server as never, 'listening');

  const peer = await client(to, `dying-${to}`);
  peer.post(request(to, `req-${to}`, 1));
  await vi.waitFor(() => expect(closed).toBe(true));
  expect(portsHoldLoop(before)).toBe(true);

  await peer.die();
  await vi.waitFor(() => expect(portsHoldLoop(before)).toBe(false));
});
