/** `listen` where the processes of a project share a table of ports (ADR-0671). */
import { once } from 'node:events';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import {
  createPortTable,
  endRun,
  inheritPortTable,
  leavePort,
  portBind,
  portOwner,
  portTableForWorker,
  realmRecord,
  takePort,
} from '@riftydev/io';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { request } from '../http/client.ts';
import { createServer } from '../http/server.ts';
import net from '../net.ts';
import type { Inflow, PipeFrame } from '../pipe.ts';
import { kAccept } from '../port-registrations.ts';
import { portChannelNameForPort } from '../ws/channel.ts';
import { portName, postOnce, requestSiblingRealm, serveSiblingRealms } from './loopback.ts';
import { holdChannel } from './realm-life.ts';

const KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
const TABLE = Symbol.for('rifty.host.port-table.v1');
beforeEach(() => createPortTable());
afterEach(() => Reflect.deleteProperty(realmRecord, TABLE));

const failure = (server: ReturnType<typeof createServer>) =>
  once(server as never, 'error').then(([err]) => err as NodeJS.ErrnoException);

it('the port is taken as `listen` returns, and free as `close` does', () => {
  const server = createServer().listen(3000);
  expect(portOwner(3000)).not.toBe(0);
  server.close();
  expect(portOwner(3000)).toBe(0);
});

it('`listen(0)` with every port of the range taken is EADDRINUSE, as in Node', async () => {
  for (let port = 49_152; port <= 65_535; port++) takePort(port);
  expect(await failure(createServer().listen(0))).toMatchObject({
    code: 'EADDRINUSE',
    syscall: 'listen',
  });
  leavePort(50_000);
  const server = createServer().listen(0);
  await once(server as never, 'listening');
  expect(server.address()).toMatchObject({ port: 50_000 });
  server.close();
});

const ask = (port: number, method = 'GET', probeMs = 60_000) => {
  const signal = new AbortController().signal;
  const exchange = { url: `http://localhost:${port}/`, method, headers: [], body: null, signal };
  return requestSiblingRealm(port, exchange, probeMs, new Error('refused'));
};

it('a client of a port nobody has is refused at once', async () => {
  await expect(ask(3002)).rejects.toThrow('refused');
});

it('a client of a port nobody has is refused before its upload is over', async () => {
  const req = request({ port: 3003, method: 'POST' });
  req.write('a');
  const [err] = await once(req as never, 'error');
  expect(err).toMatchObject({ code: 'ECONNREFUSED' });
});

it('a WebSocket client is refused at once where a killed process still has the lock', async () => {
  // Chromium keeps it for 2 s if the process was computing.
  const release = holdChannel(portChannelNameForPort(3005));
  const headers = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': KEY };
  const [err] = await once(request({ port: 3005, headers }).end() as never, 'error');
  expect(err).toMatchObject({ code: 'ECONNREFUSED' });
  release();
});

/** `take` as another process does. */
const inAnother = (take: () => void) => {
  const other = portTableForWorker();
  const mine = Object.getOwnPropertyDescriptor(realmRecord, TABLE) as PropertyDescriptor;
  Reflect.deleteProperty(realmRecord, TABLE);
  inheritPortTable(other);
  take();
  Object.defineProperty(realmRecord, TABLE, mine);
  return other?.run;
};

it('a port of another process is refused without a wait', async () => {
  inAnother(() => takePort(3001));
  let ticked = false;
  const refused = failure(createServer().listen(3001)).then((err) => [err.code, ticked]);
  setTimeout(() => {
    ticked = true;
  });
  expect(await refused).toEqual(['EADDRINUSE', false]);
});

it('a port that changes hands as the request goes out is reset, the next server hears nothing', async () => {
  const owner = inAnother(() => takePort(3004));
  const next = new BroadcastChannel(portName(3004));
  const heard: unknown[] = [];
  next.onmessage = ({ data }) => heard.push(data);
  const answer = ask(3004, 'POST');
  endRun(owner);
  inAnother(() => takePort(3004));
  await expect(answer).rejects.toMatchObject({ code: 'ECONNRESET' });
  // Whatever the client posted before has come too.
  const last = new BroadcastChannel(portName(3004));
  last.postMessage('last');
  await once(next as never, 'message');
  expect(heard).toEqual(['last']);
  next.close();
  last.close();
});

it('a server that has the port but did not hear the request yet gets it once', async () => {
  takePort(3006);
  const answer = ask(3006, 'POST', 20);
  await new Promise((resolve) => setTimeout(resolve, 5));
  let served = 0;
  const stop = serveSiblingRealms(3006, () => new Response(`${++served}`));
  expect(await (await answer).text()).toBe('1');
  expect(await (await ask(3006)).text()).toBe('2');
  stop();
});

it('a thread that runs on past its process does not answer for a port that is another’s', async () => {
  let served = 0;
  const stop = serveSiblingRealms(3007, () => new Response(`${++served}`));
  const owner = inAnother(() => takePort(3007));
  const beside = new BroadcastChannel(portName(3007));
  const answer = ask(3007, 'GET', 20);
  // The request, then the question who heard it.
  for (const _frame of ['open', 'probe']) await once(beside as never, 'message');
  beside.close();
  endRun(owner);
  await expect(answer).rejects.toMatchObject({ code: 'ECONNRESET' });
  expect(served).toBe(0);
  stop();
});

/** A server of bytes in another process: greets, and closes. `heard`: what each client sent early. */
const greeter = (heard: PipeFrame[][]) =>
  Object.assign(() => new Response(), {
    [kAccept]: async (connection: string, _realm: string, _from: unknown, inflow?: Inflow) => {
      const frames: PipeFrame[] = [];
      heard.push(frames);
      inflow?.take((frame) => {
        frames.push(frame);
        if ('moved' in frame) inflow.stop();
      });
      postOnce(connection, { accept: 'another realm' });
      postOnce(connection, { data: new TextEncoder().encode('220 hello') });
      postOnce(connection, { end: true });
      return true;
    },
  });
/** A connection to a server of this realm, as another process has it. */
const dial = async (port: number) => {
  const socket = net.connect(port);
  // As the kernel's backlog has it.
  await once(socket as never, 'connect');
  return socket;
};

it('a server that has the port but did not hear a socket yet lets it in once, with what it wrote', async () => {
  takePort(3008, 'bytes');
  const socket = await dial(3008);
  const greeting = once(socket as never, 'data');
  // Before the server answers: the kernel has it.
  await new Promise<void>((resolve) => void socket.write('early', () => resolve()));
  const heard: PipeFrame[][] = [];
  const stop = serveSiblingRealms(3008, greeter(heard));
  expect(String((await greeting)[0])).toBe('220 hello');
  await once(socket.end() as never, 'finish');
  const sent = [[{ data: new TextEncoder().encode('early') }, { moved: true }]];
  await vi.waitFor(() => expect(heard).toEqual(sent));
  stop();
});

it('a server that let a client in keeps nothing of what that one sent before', async () => {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  takePort(3011, 'bytes');
  const socket = await dial(3011);
  for (const byte of [1, 2, 3]) socket.write(Buffer.alloc(65_536, byte));
  const heard: WeakRef<Uint8Array>[] = [];
  const hear = (frame: PipeFrame): void =>
    void ('data' in frame && heard.push(new WeakRef(frame.data)));
  let inflow: Inflow | undefined;
  const accept = async (connection: string, _realm: string, _from: unknown, given?: Inflow) => {
    // The client's first words are behind its knock.
    await new Promise((resolve) => setTimeout(resolve));
    inflow = given;
    given?.take(hear);
    postOnce(connection, { accept: 'another realm' });
    return true;
  };
  const stop = serveSiblingRealms(
    3011,
    Object.assign(() => new Response(), { [kAccept]: accept }),
  );
  await vi.waitFor(() => expect(heard).toHaveLength(3));
  // Until they are gone, and a number: a failed `expect` keeps what it was given.
  const left = () => heard.filter((ref) => ref.deref()).length;
  for (let i = 0; i < 200 && left() > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    collect();
  }
  expect(left()).toBe(0);
  inflow?.stop();
  socket.destroy();
  stop();
});

it('a server slower than the client’s question has the connection once', async () => {
  takePort(3010, 'bytes');
  const beside = new BroadcastChannel(portName(3010));
  // Twice: what the first one is answered has come back by then.
  let questions = 0;
  const asked = new Promise<void>((resolve) => {
    beside.onmessage = ({ data }) => void ('probe' in data && ++questions === 2 && resolve());
  });
  const heard: PipeFrame[][] = [];
  const { [kAccept]: accept } = greeter(heard);
  const slow: typeof accept = async (...args) => {
    await asked;
    return accept(...args);
  };
  const stop = serveSiblingRealms(
    3010,
    Object.assign(() => new Response(), { [kAccept]: slow }),
  );
  // A second word of the first one would be heard before the next client's.
  for (const nth of [1, 2]) {
    const socket = await dial(3010);
    await once(socket as never, 'data');
    expect(heard).toHaveLength(nth);
    socket.destroy();
  }
  beside.close();
  stop();
});

it('a server that does not let a client in keeps nothing of it, and closes its channel', async () => {
  const closed = vi.spyOn(BroadcastChannel.prototype, 'close');
  const answers = [
    () => new Response(),
    Object.assign(() => new Response(), { [kAccept]: async () => false }),
    Object.assign(() => new Response(), { [kAccept]: () => Promise.reject(new Error('mine')) }),
  ];
  const uncaught = new Promise((resolve) =>
    process.prependOnceListener('uncaughtException', resolve),
  );
  const others = process.listeners('uncaughtException').slice(1);
  for (const other of others) process.off('uncaughtException', other);
  for (const [nth, handler] of answers.entries()) {
    const port = 3020 + nth;
    takePort(port, 'bytes'); // What the client read; an `http.Server` may have it by now.
    const stop = serveSiblingRealms(port, handler);
    const socket = await dial(port);
    socket.write('x');
    const [error] = await once(socket as never, 'error');
    expect(error).toMatchObject({ code: 'ECONNRESET' });
    closed.mockClear();
    stop();
    expect(closed).toHaveBeenCalledOnce();
  }
  expect(await uncaught).toMatchObject({ message: 'mine' });
  for (const other of others) process.on('uncaughtException', other);
  closed.mockRestore();
});

for (const [name, change] of [
  ['another process takes the port', () => endRun(runs.pop())],
  ['its server listens there anew', () => leavePort(3009)],
] as const)
  it(`${name} as a socket knocks: the connection is reset, the next one goes to who listens now`, async () => {
    if (name.startsWith('another')) runs.push(inAnother(() => takePort(3009, 'bytes')));
    else takePort(3009, 'bytes');
    const socket = await dial(3009);
    socket.write('x');
    change();
    takePort(3009, 'bytes');
    const heard: PipeFrame[][] = [];
    const stop = serveSiblingRealms(3009, greeter(heard));
    const [error] = await once(socket as never, 'error');
    expect(error).toMatchObject({ code: 'ECONNRESET', syscall: 'read' });
    expect(heard).toEqual([]);
    const next = await dial(3009);
    expect(String((await once(next as never, 'data'))[0])).toBe('220 hello');
    next.destroy();
    stop();
  });
const runs: (number | undefined)[] = [];

it('a knock that was on its way to the listener before is not for the one that hears it', async () => {
  takePort(3011, 'bytes');
  const before = portBind(3011);
  leavePort(3011);
  takePort(3011, 'bytes');
  const heard: string[] = [];
  const accept = async (connection: string) => heard.push(connection) > 0;
  const stop = serveSiblingRealms(
    3011,
    Object.assign(() => new Response(), { [kAccept]: accept }),
  );
  const channel = new BroadcastChannel(portName(3011));
  for (const bind of [before, portBind(3011)])
    channel.postMessage({ connection: `to ${bind}`, realm: 'other', from: {}, early: false, bind });
  await vi.waitFor(() => expect(heard).toContain(`to ${portBind(3011)}`));
  expect(heard).toHaveLength(1);
  channel.close();
  stop();
});

it('a client gives its port back as it closes', async () => {
  takePort(3012, 'bytes');
  const socket = await dial(3012);
  const { localPort } = socket as unknown as { localPort: number };
  expect(takePort(localPort)).toBe(false);
  socket.destroy();
  expect(takePort(localPort)).toBe(true);
});
