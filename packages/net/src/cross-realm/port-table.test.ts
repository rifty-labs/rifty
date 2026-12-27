/** `listen` where the processes of a project share a table of ports (ADR-0671). */
import { once } from 'node:events';
import {
  createPortTable,
  endRun,
  inheritPortTable,
  leavePort,
  portOwner,
  portTableForWorker,
  realmRecord,
  takePort,
} from '@riftydev/io';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { request } from '../http/client.ts';
import { createServer } from '../http/server.ts';
import { portChannelNameForPort } from '../ws/channel.ts';
import { portName, requestSiblingRealm, serveSiblingRealms } from './loopback.ts';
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
