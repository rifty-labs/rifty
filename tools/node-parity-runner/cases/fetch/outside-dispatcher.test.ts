/**
 * Undici's requests that leave the project: a redirect from a loopback server, npm `undici` by the
 * slot it shares with `fetch`. Real egress, as `http/client-decoded-body.test.ts`.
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
  server = createServer((req, res) => {
    if (req.url === '/back') return void res.writeHead(302, { location: '/dest' }).end();
    req.resume().on('end', () => res.end('dest'));
  });
  const address = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .find((info) => info.family === 'IPv4' && !info.internal)?.address;
  if (address === undefined) throw new Error('no non-loopback IPv4 interface');
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  base = `http://${address}:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const program = (): ParityCase => ({
  kind: 'http',
  nodeFetch: true,
  drainCapMs: 4_000,
  code: `
    const http = require('node:http');
    const outside = ${JSON.stringify(base)};
    const dispatch = (options) => new Promise((resolve, reject) => {
      let body = '';
      globalThis[Symbol.for('undici.globalDispatcher.1')].dispatch({ origin: outside, path: '/dest', method: 'POST', ...options }, {
        onConnect(abort) { this.abort = abort; options.connected?.(abort); }, onHeaders: () => true,
        onData: (chunk) => { body += chunk; return true; }, onComplete: () => resolve(body), onError: reject,
      });
    });
    const server = http.createServer((req, res) => res.writeHead(307, { location: outside + req.url }).end());
    server.listen(0, async () => {
      const base = 'http://localhost:' + server.address().port;
      for (const path of ['/dest', '/back']) {
        const answer = await fetch(base + path);
        console.log(path, answer.url, answer.redirected, answer.clone().url, await answer.text());
      }
      server.close();
      console.log('uploaded', await dispatch({ body: (async function* () { yield Buffer.from('a'); })() }));
      for (const [name, rest] of [
        ['stalled', () => new Promise(() => {})],
        ['endless', () => new Promise((resolve) => setTimeout(resolve, 5))],
      ]) {
        let abort;
        const body = (async function* () {
          setTimeout(() => abort(new Error('stop')), 50);
          for (;;) { yield Buffer.from('a'); await rest(); }
        })();
        await dispatch({ body, connected: (run) => { abort = run; } }).catch((error) => console.log(name, error.message));
      }
      // Nothing holds the process now.
    });
  `,
});

it('keeps the final URL, and lets an aborted upload go', async () => {
  const node = await runInNode(program());
  expect(node).toContain(`/back ${base}/dest true ${base}/dest dest`);
  const rifty = await runInRifty(program());
  expect(rifty).toEqual(node);
}, 20_000);

it('says which headers of the caller the browser does not send, not which undici adds', async () => {
  const output = await runInRifty({
    kind: 'http',
    nodeFetch: true,
    code: `
      const dispatch = (name, headers) => new Promise((resolve) => {
        const end = (line) => { console.log(name, line); resolve(); };
        globalThis[Symbol.for('undici.globalDispatcher.1')].dispatch({ origin: ${JSON.stringify(base)}, path: '/dest', method: 'POST', headers }, {
          onConnect() {}, onHeaders: () => true, onData: () => true, onComplete: () => end('sent'),
          onError: (error) => end(error.feature + ' ' + error.message),
        });
      });
      (async () => {
        await dispatch('plain', { 'content-length': '0' });
        await dispatch('close', { connection: 'close', host: 'other' });
        await dispatch('mode', { 'sec-fetch-mode': 'no-cors' });
      })();
    `,
  });
  const lines = output.trim().split('\n');
  expect(lines[0]).toBe('plain sent');
  const warned = [...output.matchAll(/\[RIFTY_FETCH_HEADER\] Warning: fetch: the '(.*?)'/g)];
  expect(warned.map(([, name]) => name)).toEqual(['host', 'connection']);
  expect(lines).toContain('close sent');
  expect(lines.at(-1)).toMatch(/^mode fetch\.requestHeaders .*sec-fetch-mode/);
});
