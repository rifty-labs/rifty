/**
 * An answer that came before the request's end, over a connection that closes: a request ended in the
 * response's `'end'` is closed ahead of a timer set there, so a late `end(chunk)` is dropped, as in Node
 * (#1735). Open, it fails with `ERR_STREAM_WRITE_AFTER_END`.
 */
import { type Server, createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';

let server: Server;
let to: string;
beforeAll(async () => {
  const host = Object.values(networkInterfaces())
    .flat()
    .find((info) => info?.family === 'IPv4' && !info.internal)?.address;
  if (host === undefined) throw new Error('no non-loopback IPv4 interface');
  server = createServer((_req, res) => res.writeHead(413).end('no'));
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  const listening = server.address();
  if (listening === null || typeof listening === 'string') throw new Error('server has no port');
  to = JSON.stringify({ host, port: listening.port, method: 'PUT', agent: false });
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

it('a request answered early is closed ahead of a due timer', async () => {
  const program: ParityCase = {
    kind: 'http',
    drainCapMs: 10_000,
    code: `
      const http = require('node:http');
      const log = [];
      let left = 2;
      const over = () => { if (--left === 0) setImmediate(() => console.log(log.join(', '))); };
      const req = http.request(${to}, (res) => {
        res.resume().on('end', () => {
          req.end();
          setTimeout(() => {
            log.push('end(chunk)');
            req.end('z');
            over();
          }, 0);
          // The timer is due before the loop goes on.
          for (const until = performance.now() + 20; performance.now() < until; );
        });
      });
      req.on('error', (error) => log.push('error ' + error.code));
      req.on('close', () => { log.push('close'); over(); });
      req.write('a');
    `,
  };
  expect((await runInNode(program)).trim()).toBe('close, end(chunk)');
  expect((await runInRifty(program)).trim()).toBe('close, end(chunk)');
});
