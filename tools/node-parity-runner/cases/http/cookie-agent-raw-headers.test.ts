/**
 * http-cookie-agent (original tarballs: 9.0.0 and 6.0.8, tough-cookie 4) after a
 * login, requests with object headers, raw arrays (flat, pairs, one with its own `Cookie`) and none.
 * Node renders a raw array in the constructor; the agent finds `_header` set and renders again from
 * the request's own headers: its cookie goes, every raw header (`Host` too) stays behind, and a
 * default server answers 400. Seen by a server of the program's and as bytes on a socket.
 * Next to it, tough-cookie by hand into a raw array, no agent: the program's headers as given.
 */
import { describe, expect, it } from 'vitest';
import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';

const code = `
  const http = require('node:http');
  const net = require('node:net');
  const { HttpCookieAgent } = require('http-cookie-agent/http');
  const { CookieJar } = require('tough-cookie');
  // The runner's drain counts timers, not sockets.
  const alive = setInterval(() => {}, 1000);
  const call = (o) => new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', method: 'GET', path: '/', ...o }, (res) => {
      let t = '';
      res.on('data', (d) => (t += d));
      res.on('end', () => resolve(res.statusCode + ' ' + t));
    });
    req.on('error', (e) => resolve('error ' + (e.code ?? e.message)));
    req.end(o.method === 'PUT' ? 'ab' : undefined);
  });
  (async () => {
    const wire = [];
    const bytes = net.createServer((s) => {
      let b = '';
      s.on('data', (d) => {
        b += d;
        if (!b.includes('\\r\\n\\r\\n')) return;
        if (b.startsWith('PUT') && !b.endsWith('ab')) return;
        wire.push(b);
        const cookie = b.startsWith('POST /login') ? 'Set-Cookie: sid=1; Path=/\\r\\n' : '';
        s.end('HTTP/1.1 200 OK\\r\\n' + cookie + 'Content-Length: 2\\r\\nConnection: close\\r\\n\\r\\nok');
      });
    });
    const server = http.createServer((q, s) => {
      if (q.url === '/login') s.setHeader('Set-Cookie', 'sid=1; Path=/');
      s.end([q.headers.cookie, q.headers.host && 'host', q.headers['x-a']].join());
    });
    for (const s of [bytes, server]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
    for (const [label, s] of [['server', server], ['bytes', bytes]]) {
      const { port } = s.address();
      const host = '127.0.0.1:' + port;
      const jar = new CookieJar();
      const agent = new HttpCookieAgent({ cookies: { jar } });
      const rows = [
        ['login', { agent, method: 'POST', path: '/login' }],
        ['object', { agent, headers: { 'x-a': '1' } }],
        ['flat', { agent, headers: ['Host', host, 'x-a', '1'] }],
        ['pairs', { agent, headers: [['Host', host], ['x-a', '1']] }],
        ['own cookie', { agent, headers: ['Host', host, 'Cookie', 'mine=1'] }],
        // As a proxy passes on \`rawHeaders\`: the length and the kept connection outlive the head.
        ['forwarded', { agent, method: 'PUT', headers: ['Host', host, 'Connection', 'keep-alive', 'Content-Length', '2'] }],
        ['none', { agent }],
        // After the login: read when its turn comes.
        ['jar by hand', () => ({ headers: ['Host', host, 'Cookie', jar.getCookieStringSync('http://' + host + '/'), 'x-a', '1'] })],
      ];
      for (const [name, o] of rows)
        console.log(label, name, '->', await call({ port, ...(typeof o === 'function' ? o() : o) }));
    }
    const { port } = bytes.address();
    for (const head of wire) console.log(JSON.stringify(head.replaceAll(String(port), 'PORT')));
    bytes.close();
    server.close();
    clearInterval(alive);
  })();
`;

const NODE = [
  'server login -> 200 ,host,',
  'server object -> 200 sid=1,host,1',
  'server flat -> 400 ',
  'server pairs -> 400 ',
  'server own cookie -> 400 ',
  'server forwarded -> 400 ',
  'server none -> 200 sid=1,host,',
  'server jar by hand -> 200 sid=1,host,1',
  'bytes login -> 200 ok',
  'bytes object -> 200 ok',
  'bytes flat -> 200 ok',
  'bytes pairs -> 200 ok',
  'bytes own cookie -> 200 ok',
  'bytes forwarded -> 200 ok',
  'bytes none -> 200 ok',
  'bytes jar by hand -> 200 ok',
  '"POST /login HTTP/1.1\\r\\nHost: 127.0.0.1:PORT\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n"',
  '"GET / HTTP/1.1\\r\\nx-a: 1\\r\\nHost: 127.0.0.1:PORT\\r\\nCookie: sid=1\\r\\nConnection: close\\r\\n\\r\\n"',
  '"GET / HTTP/1.1\\r\\nCookie: sid=1\\r\\nConnection: close\\r\\n\\r\\n"',
  '"GET / HTTP/1.1\\r\\nCookie: sid=1\\r\\nConnection: close\\r\\n\\r\\n"',
  '"GET / HTTP/1.1\\r\\nCookie: sid=1\\r\\nConnection: close\\r\\n\\r\\n"',
  '"PUT / HTTP/1.1\\r\\nCookie: sid=1\\r\\nConnection: keep-alive\\r\\nContent-Length: 2\\r\\n\\r\\nab"',
  '"GET / HTTP/1.1\\r\\nHost: 127.0.0.1:PORT\\r\\nCookie: sid=1\\r\\nConnection: close\\r\\n\\r\\n"',
  '"GET / HTTP/1.1\\r\\nHost: 127.0.0.1:PORT\\r\\nCookie: sid=1\\r\\nx-a: 1\\r\\nConnection: keep-alive\\r\\n\\r\\n"',
].join('\n');

describe('http-cookie-agent with raw array headers: rifty against Node 24', () => {
  for (const tree of ['v9', 'v6']) {
    it(`${tree}: the agent's second render, as Node's`, async () => {
      const files = npmTreeFiles(
        new URL('../../fixtures/npm/cookie-agent/', import.meta.url),
        tree,
      );
      const program: ParityCase = { kind: 'http', code, setup: { files }, drainCapMs: 20_000 };
      const node = await runInNode(program, { timeoutMs: 30_000 });
      expect(node.trim()).toBe(NODE);
      expect((await runInRifty(program)).trim()).toBe(node.trim());
    }, 60_000);
  }
});
