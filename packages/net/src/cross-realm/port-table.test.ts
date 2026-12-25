/** `listen` where the processes of a project share a table of ports (ADR-0671). */
import { once } from 'node:events';
import {
  createPortTable,
  endRun,
  inheritPortTable,
  leavePort,
  portOwner,
  portTableForWorker,
  takePort,
} from '@riftydev/io';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { request } from '../http/client.ts';
import { createServer } from '../http/server.ts';
import { channelNameFor, portChannelNameForPort } from '../ws/channel.ts';
import { dispatchCrossRealmLoopback, previewPortChannelUrl } from './preview-port.ts';
import { holdChannel } from './realm-life.ts';

const KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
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
  const mine = Object.getOwnPropertyDescriptor(globalThis, TABLE) as PropertyDescriptor;
  Reflect.deleteProperty(globalThis, TABLE);
  inheritPortTable(other);
  take();
  Object.defineProperty(globalThis, TABLE, mine);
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

it('an upload whose server is replaced as it goes out is reset, the next server hears nothing', async () => {
  const owner = inAnother(() => takePort(3004));
  const next = new BroadcastChannel(channelNameFor(previewPortChannelUrl(3004)));
  const heard: string[] = [];
  // The client's last frame: whatever it sent before has come too.
  const left = new Promise<void>((resolve) => {
    next.onmessage = ({ data }) => {
      heard.push(data.type);
      if (data.type === 'cancel') resolve();
    };
  });
  const upload = { url: 'http://localhost:3004/', method: 'POST', headers: {}, body: null };
  const answer = dispatchCrossRealmLoopback(3004, upload, { owner });
  endRun(owner);
  inAnother(() => takePort(3004));
  await expect(answer).rejects.toMatchObject({ code: 'ECONNRESET' });
  await left;
  expect(heard).toEqual(['cancel']);
  next.close();
});
