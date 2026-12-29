/** The client's end of an upgrade against a server in another realm: what ends it, what holds its process. */
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REALM, REALM_LOCK_PREFIX } from '../cross-realm/realm-life.ts';
import { portsHoldLoop } from '../registry.ts';
import { portChannelNameForPort } from '../ws/channel.ts';
import http, { type IncomingMessage } from './index.ts';
import './upgrade-file.fixture.ts';

type Mode =
  | '401cut'
  | '401destroy'
  | '401exit'
  | '401kept'
  | 'accept'
  | 'busy'
  | 'bye'
  | 'compute'
  | 'exit'
  | 'late'
  | 'late401'
  | 'plain'
  | 'raw'
  | 'reply'
  | 'silent'
  | 'unnamed'
  | 'unread'
  | 'unref';
interface Upgraded {
  on(event: string, listener: (value: never) => void): this;
  ref(): this;
  unref(): this;
  setTimeout(ms: number): this;
  destroy(): void;
  readonly readableLength: number;
  write(bytes: Uint8Array): boolean;
  removeAllListeners(): this;
}

const workers: Worker[] = [];
afterEach(async () => {
  await Promise.all(workers.splice(0).map(kill));
});

/** Node 24.16 grants a dead thread's lock only at the next lock request, of any name. */
async function kill(worker: Worker): Promise<void> {
  await worker.terminate();
  await navigator.locks.request('next', () => {});
}

async function serve(mode: Mode): Promise<{ worker: Worker; port: number }> {
  const worker = new Worker(new URL('./upgrade-server.fixture.mjs', import.meta.url), {
    workerData: { mode },
    execArgv: ['--experimental-transform-types', '--disable-warning=ExperimentalWarning'],
  });
  workers.push(worker);
  const [port] = (await once(worker, 'message')) as [number];
  return { worker, port };
}

function dial(port: number, options: object = {}) {
  const headers = {
    connection: 'Upgrade',
    upgrade: 'websocket',
    'sec-websocket-version': '13',
    'sec-websocket-key': 'AQIDBAUGBwgJCgsMDQ4PEA==',
  };
  const request = http.request({ hostname: 'localhost', port, headers, ...options });
  const outcome = new Promise<Upgraded | Error>((resolve) => {
    request.on('upgrade', (_res: unknown, socket: unknown) => resolve(socket as Upgraded));
    request.on('error', (error: unknown) => resolve(error as Error));
  });
  request.end();
  return { request, outcome };
}

const open = async (port: number): Promise<Upgraded> => {
  const socket = await dial(port).outcome;
  if (socket instanceof Error) throw socket;
  return socket;
};
/** What a program reads of an answer that is no upgrade. */
const answer = (request: ReturnType<typeof dial>['request']) =>
  new Promise<unknown[]>((resolve, reject) => {
    request.on('error', reject);
    request.on('response', (response: unknown) => {
      const res = response as IncomingMessage;
      let body = '';
      let failure: string | undefined;
      res.on('data', (chunk: unknown) => {
        body += String(chunk);
      });
      res.on('error', (error: unknown) => {
        const { code, message } = error as Error & { code?: string };
        failure = `${code} ${message}`;
      });
      res.on('close', () => resolve([res.statusCode, body, failure]));
    });
  });
const ended = (socket: Upgraded) => new Promise<void>((resolve) => socket.on('end', resolve));
const released = () => vi.waitFor(() => expect(portsHoldLoop()).toBe(false), { timeout: 5_000 });

describe('a WebSocket client of a server in another process', () => {
  // First: a realm takes its lock once.
  it('asks who is there only after its own lock let it dial', async () => {
    let free!: () => void;
    const taken = new Promise<void>((resolve) => {
      free = resolve;
    });
    void navigator.locks.request(REALM_LOCK_PREFIX + REALM, () => taken);
    const { port } = await serve('accept');
    // Later than the client's first question.
    const { request, outcome } = dial(port, { timeout: 800 });
    request.on('timeout', free);
    const socket = await outcome;
    expect(socket).not.toBeInstanceOf(Error);
    (socket as Upgraded).destroy();
    await released();
  });

  it('hears a server that dies in the task that accepted it', async () => {
    const { worker, port } = await serve('exit');
    const over = once(worker, 'exit');
    const end = ended(await open(port));
    await over;
    await navigator.locks.request('next', () => {});
    await end;
    await released();
  });

  it('is let go by a dead server whose data it never read', async () => {
    const { worker, port } = await serve('unread');
    const over = once(worker, 'exit');
    const socket = await open(port);
    await over;
    await navigator.locks.request('next', () => {});
    await released();
    const data = new Promise<unknown>((resolve) => socket.on('data', resolve));
    expect(String(await data)).toContain('hi');
  });

  it('keeps a client that has not read the Close until its server is gone', async () => {
    const { worker, port } = await serve('bye');
    const socket = await open(port);
    await vi.waitFor(() => expect(socket.readableLength).toBe(8));
    expect(portsHoldLoop()).toBe(true);
    await kill(worker);
    await released();
  });

  it('is let go by a dead server whose reply to its Close it never read', async () => {
    const { worker, port } = await serve('reply');
    const socket = await open(port);
    // Close 4001, its mask zero.
    socket.write(Uint8Array.of(0x88, 0x82, 0, 0, 0, 0, 0x0f, 0xa1));
    await vi.waitFor(() => expect(socket.readableLength).toBe(4));
    await kill(worker);
    await released();
  });

  it('hears a server killed while it computes since it accepted', async () => {
    const { worker, port } = await serve('compute');
    const end = ended(await open(port));
    await kill(worker);
    await end;
    await released();
  });

  it('waits for a server busy at the handshake', async () => {
    (await open((await serve('busy')).port)).destroy();
    await released();
  });

  it('is served as any request by a server without an upgrade listener', async () => {
    const { port } = await serve('plain');
    expect(await answer(dial(port).request)).toEqual([200, 'page', undefined]);
    await released();
  });

  it('reads the refusal of a server that destroys the socket at once', async () => {
    const { port } = await serve('401destroy');
    expect(await answer(dial(port).request)).toEqual([401, 'no', undefined]);
    await released();
  });

  it('hears a server that dies in the middle of its refusal', async () => {
    const { worker, port } = await serve('401exit');
    const over = once(worker, 'exit');
    const reply = answer(dial(port).request);
    await over;
    await navigator.locks.request('next', () => {});
    expect(await reply).toEqual([401, 'no', 'ECONNRESET aborted']);
    await released();
  });

  it('is let go, and its server too, by a refusal whose socket the server keeps', async () => {
    const { worker, port } = await serve('401kept');
    const heard = once(worker, 'message');
    expect(await answer(dial(port).request)).toEqual([401, 'no', undefined]);
    await released();
    expect(await heard).toEqual([false]);
  });

  it('leaves in the middle of a refusal: its server hears the end', async () => {
    const { worker, port } = await serve('401cut');
    const heard = once(worker, 'message');
    const { request } = dial(port);
    request.on('response', (response: unknown) =>
      (response as IncomingMessage).once('data', () => request.destroy()),
    );
    expect(await answer(request)).toEqual([401, 'no', 'ECONNRESET aborted']);
    expect(await heard).toEqual([false]);
    await released();
  });

  it('leaves before the answer: its server hears the end and is not held', async () => {
    const { worker, port } = await serve('late401');
    const { request, outcome } = dial(port);
    await once(worker, 'message');
    const freed = once(worker, 'message');
    request.destroy();
    expect(await outcome).toMatchObject({ code: 'ECONNRESET' });
    expect(await freed).toEqual([[true, false]]);
    await released();
  });

  it('is refused where a server speaks no HTTP', async () => {
    const { port } = await serve('raw');
    expect(await dial(port).outcome).toMatchObject({ code: 'ECONNREFUSED' });
    expect(portsHoldLoop()).toBe(false);
  });

  it('is refused where nobody listens', async () => {
    expect(await dial(4390).outcome).toMatchObject({ code: 'ECONNREFUSED', port: 4390 });
    expect(portsHoldLoop()).toBe(false);
  });

  it('is refused by a port that began to listen only after it dialled', async () => {
    const { worker, port } = await serve('late');
    const heard = new BroadcastChannel(portChannelNameForPort(port));
    const { outcome } = dial(port);
    await once(heard, 'message');
    heard.close();
    worker.postMessage('listen');
    const first = await Promise.race([once(worker, 'message'), outcome]);
    expect(first).toEqual(['listening']);
    expect(await outcome).toMatchObject({ code: 'ECONNREFUSED' });
    expect(portsHoldLoop()).toBe(false);
  });

  it("times out as its request's `timeout` says", async () => {
    const { port } = await serve('silent');
    const { request, outcome } = dial(port, { timeout: 200 });
    request.on('timeout', () => request.destroy(new Error('timed out')));
    expect(await outcome).toMatchObject({ message: 'timed out' });
    await released();
  });

  it('gets no answer before the lock that tells of its server’s death is held', async () => {
    const { worker, port } = await serve('unnamed');
    const { outcome } = dial(port);
    const first = await Promise.race([once(worker, 'message'), outcome]);
    expect(first).toEqual(['free']);
    ((await outcome) as Upgraded).destroy();
    await released();
  });

  it('holds its process until `unref()` or its end', async () => {
    const { port } = await serve('accept');
    const socket = await open(port);
    expect(portsHoldLoop()).toBe(true);
    socket.unref();
    expect(portsHoldLoop()).toBe(false);
    socket.ref();
    expect(portsHoldLoop()).toBe(true);
    socket.destroy();
    await released();
    socket.ref();
    expect(portsHoldLoop()).toBe(false);
  });

  it('leaves its idle timer out of what holds the process', async () => {
    const { port } = await serve('accept');
    const socket = await open(port);
    const timers = () =>
      process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
    const before = timers();
    socket.setTimeout(60_000);
    expect(timers()).toBe(before);
    socket.destroy();
    await released();
  });

  it('is let go by a server that unref()s its end', async () => {
    const { worker, port } = await serve('unref');
    const held = once(worker, 'message');
    const socket = await open(port);
    expect(await held).toEqual([[true, false, true]]);
    socket.destroy();
    await released();
  });

  it('is let go by `destroy()` of a socket stripped of its listeners', async () => {
    const socket = await open((await serve('accept')).port);
    socket.removeAllListeners();
    socket.destroy();
    await released();
  });

  it('holds its process no longer than the attempt', async () => {
    const { worker, port } = await serve('silent');
    const { request, outcome } = dial(port);
    await once(worker, 'message');
    expect(portsHoldLoop()).toBe(true);
    request.socket?.destroy();
    expect(await outcome).toMatchObject({ code: 'ECONNRESET' });
    await released();
  });
});

it('waits for no death of its own realm when it serves its own client', async () => {
  const mine = async () =>
    ((await navigator.locks.query()).pending ?? []).filter(
      ({ name }) => name === REALM_LOCK_PREFIX + REALM,
    ).length;
  const key = 'AQIDBAUGBwgJCgsMDQ4PEA==258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
  const accept = createHash('sha1').update(key).digest('base64');
  const server = http.createServer();
  server.on('upgrade', (_req: unknown, socket: unknown) =>
    (socket as Upgraded).write(
      Buffer.from(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      ),
    ),
  );
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const before = await mine();
  const socket = await open((server.address() as { port: number }).port);
  expect(await mine()).toBe(before);
  socket.destroy();
  server.close();
  await released();
});
