/** `listen` where the processes of a project share a table of ports (ADR-0671). */
import { once } from 'node:events';
import {
  createPortTable,
  inheritPortTable,
  leavePort,
  portOwner,
  portTableForWorker,
  takePort,
} from '@riftydev/io';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { request } from '../http/client.ts';
import { createServer } from '../http/server.ts';
import { dispatchCrossRealmLoopback } from './preview-port.ts';

const TABLE = Symbol.for('rifty.host.port-table.v1');
beforeEach(() => createPortTable());
afterEach(() => Reflect.deleteProperty(globalThis, TABLE));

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

it('a client of a port nobody has is refused at once', async () => {
  const request = { url: 'http://localhost:3002/', method: 'GET', headers: {}, body: null };
  expect(await dispatchCrossRealmLoopback(3002, request, { probeTimeoutMs: 60_000 })).toBe(null);
});

it('a client of a port nobody has is refused before its upload is over', async () => {
  const req = request({ port: 3003, method: 'POST' });
  req.write('a');
  const [err] = await once(req as never, 'error');
  expect(err).toMatchObject({ code: 'ECONNREFUSED' });
});

it('a port of another process is refused without a wait', async () => {
  const other = portTableForWorker();
  const mine = Object.getOwnPropertyDescriptor(globalThis, TABLE) as PropertyDescriptor;
  Reflect.deleteProperty(globalThis, TABLE);
  inheritPortTable(other);
  takePort(3001);
  Object.defineProperty(globalThis, TABLE, mine);
  let ticked = false;
  const refused = failure(createServer().listen(3001)).then((err) => [err.code, ticked]);
  setTimeout(() => {
    ticked = true;
  });
  expect(await refused).toEqual(['EADDRINUSE', false]);
});
