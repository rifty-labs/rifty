/**
 * `socket.ref()`/`unref()` of a request to the outside: an `unref()`ed one lets the process end
 * before the answer, or in the middle of its body. Beside them the setters every agent calls.
 */
import { type Server, createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';

let server: Server;
let base: string;
beforeAll(async () => {
  const address = Object.values(networkInterfaces())
    .flat()
    .find((info) => info?.family === 'IPv4' && !info.internal)?.address;
  if (address === undefined) throw new Error('no non-loopback IPv4 interface');
  server = createServer((req, res) => {
    if (req.url === '/body') res.write('early');
    setTimeout(() => res.end('late'), 1000);
  });
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  const listening = server.address();
  if (listening === null || typeof listening === 'string') throw new Error('server has no port');
  base = `http://${address}:${listening.port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const program =
  (onSocket: string, path = '/', onResponse = '', next = '') =>
  (): ParityCase => ({
    kind: 'http',
    // The host's `fetch` leaves timers in the realm, which would hold the next row.
    patchesSharedRealm: true,
    drainCapMs: 10_000,
    code: `
    const http = require('node:http');
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const base = ${JSON.stringify(base)};
    const req = http.get(base + ${JSON.stringify(path)}, { agent }, (res) => {
      console.log(res.statusCode);
      ${onResponse}
      res.on('data', (c) => console.log(String(c)));
      res.on('end', () => console.log('end'));
    });
    req.on('socket', (s) => { ${onSocket} });
    ${next}
  `,
  });

const ANSWERED = '200\nlate\nend';
it.each([
  ['ref()', program('console.log(s.ref() === s)'), `true\n${ANSWERED}`],
  ['unref()', program('console.log(s.unref() === s)'), 'true'],
  ['unref(), ref()', program('s.unref(); s.ref();'), ANSWERED],
  ['unref(), ref() later', program('s.unref(); setTimeout(() => s.ref(), 100);'), ANSWERED],
  ['unref() while it waits', program('setTimeout(() => s.unref(), 100);'), ''],
  ['unref() in the body', program('', '/body', 'res.socket.unref();'), '200\nearly'],
  ['unref() with a timeout', program("s.unref(); s.setTimeout(300, () => console.log('no'));"), ''],
  [
    'unref(), then the next request of the agent',
    program(
      '',
      '/',
      'res.socket.unref();',
      "http.get(base + '/', { agent }, () => console.log('no'));",
    ),
    ANSWERED,
  ],
  [
    'unref() of half an upload',
    program(
      '',
      '/',
      '',
      "http.request(base + '/', { method: 'POST' }).on('socket', (s) => s.unref()).write('start');",
    ),
    ANSWERED,
  ],
  [
    'the setters',
    program(
      'console.log([s.setKeepAlive(true, 1000), s.setNoDelay(true), s.setNoDelay(), s.setTimeout(5000)].every((r) => r === s), s.timeout)',
    ),
    `true 5000\n${ANSWERED}`,
  ],
])('%s', async (_, make, expected) => {
  const guest = make();
  // The runner's `http` kind keeps Node's process for its own requests.
  expect((await runInNode({ ...guest, kind: 'cjs' })).trim()).toBe(expected);
  expect((await runInRifty(guest)).trim()).toBe(expected);
});
