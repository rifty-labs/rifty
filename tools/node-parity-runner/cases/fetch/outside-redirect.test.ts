/** A redirect from a server of the project to the outside. Real egress, as `http/client-decoded-body.test.ts`. */
import { type Server, createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';

/**
 * The first case also builds the case Worker's bundle, once per runner process: 1.1 s of its 1.6 s on
 * a free core; with 4 busy loops on the core it passed Vitest's 5 s, as in CI run 51836978189, and
 * ends right after 11 s with 8. The guest's own four requests: 0.35 s then, so the 1 s drain cap stays
 * and is what a leaked handle reds at.
 */
vi.setConfig({ testTimeout: 30_000 });

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/back') return void res.writeHead(302, { location: '/dest' }).end();
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => res.end(`dest ${body}`.trim()));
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

const program = (run: string): ParityCase => ({
  kind: 'http',
  nodeFetch: true,
  code: `
    const http = require('node:http');
    const server = http.createServer((req, res) => res.writeHead(307, { location: ${JSON.stringify(base)} + req.url }).end());
    server.listen(0, async () => {
      const base = 'http://localhost:' + server.address().port;
      ${run}
      server.close();
    });
  `,
});

it('keeps the final URL and the body', async () => {
  const both = program(`
    for (const [path, init] of [['/dest'], ['/back'], ['/dest', { method: 'POST', body: 'up' }], ['/dest', { method: 'HEAD' }]]) {
      const answer = await fetch(base + path, init);
      console.log(path, answer.url, answer.redirected, answer.clone().url, await answer.text());
    }
  `);
  const node = await runInNode(both);
  expect(node).toContain(`/back ${base}/dest true ${base}/dest dest`);
  expect(node).toContain('dest up');
  expect(await runInRifty(both)).toEqual(node);
});

it('does not wait for the rest of an aborted upload', async () => {
  const both = program(`
    const blob = new Blob(['12']);
    Object.defineProperty(blob, 'stream', { value: () => new ReadableStream({ start: (c) => c.enqueue(Buffer.from('1')) }) });
    const init = { method: 'POST', body: blob, signal: AbortSignal.timeout(100) };
    await fetch(base + '/dest', init).catch((error) => console.log(error.name));
  `);
  const node = await runInNode(both);
  expect(node.trim()).toBe('TimeoutError');
  expect(await runInRifty(both)).toEqual(node);
});

it('says which headers of the caller the browser does not send, not which undici adds', async () => {
  const output = await runInRifty(
    program(`
      const row = (name, headers) => fetch(base + '/dest', { headers }).then(
        () => console.log(name, 'sent'),
        ({ cause }) => console.log(name, cause.feature, cause.message),
      );
      await row('plain');
      await row('agent', { 'user-agent': 'sdk/1' });
      await row('origin', { origin: 'http://o' });
      await row('te', { te: 'trailers' });
    `),
  );
  const lines = output.trim().split('\n');
  expect(lines[0]).toBe('plain sent');
  const warned = [...output.matchAll(/\[RIFTY_FETCH_HEADER\] Warning: fetch: the '(.*?)'/g)];
  expect(warned.map(([, name]) => name)).toEqual(['user-agent', 'origin']);
  expect(lines).toContain('agent sent');
  expect(lines).toContain('origin sent');
  expect(lines.at(-1)).toMatch(/^te fetch\.requestHeaders .*te/);
});
