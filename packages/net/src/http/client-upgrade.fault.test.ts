/** The client's end of an upgrade against a server in another realm: what ends it, what holds its process. */
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { portsHoldLoop } from '../registry.ts';
import http from './index.ts';

type Mode = 'accept' | 'busy' | 'compute' | 'exit' | 'plain' | 'raw' | 'silent' | 'unnamed';
interface Upgraded {
  on(event: string, listener: () => void): this;
  ref(): this;
  unref(): this;
  destroy(): void;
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
const ended = (socket: Upgraded) => new Promise<void>((resolve) => socket.on('end', resolve));
const released = () => vi.waitFor(() => expect(portsHoldLoop()).toBe(false), { timeout: 5_000 });

describe('a WebSocket client of a server in another process', () => {
  it('hears a server that dies in the task that accepted it', async () => {
    const { worker, port } = await serve('exit');
    const over = once(worker, 'exit');
    const end = ended(await open(port));
    await over;
    await navigator.locks.request('next', () => {});
    await end;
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

  it('is told of a server without an upgrade listener', async () => {
    const { port } = await serve('plain');
    expect(await dial(port).outcome).toMatchObject({ code: 'ECONNRESET' });
    expect(portsHoldLoop()).toBe(false);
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
