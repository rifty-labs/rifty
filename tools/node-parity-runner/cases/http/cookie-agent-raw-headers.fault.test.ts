/**
 * http-cookie-agent (original tarballs, `fixtures/npm/cookie-agent`) re-rendering a raw array head, one
 * fault at a time. The network: no listener on the port, a server that drops the connection once the
 * head is in. The agent: its jar throws while it renders, after it cleared `_header` (`torn-state`:
 * the request must fail with that error, nothing reaches the server). Each ends loud, as in Node,
 * never a hang or a head sent without the agent's cookie.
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
      res.resume();
      res.on('end', () => resolve(String(res.statusCode)));
    });
    req.on('error', (e) => resolve('error ' + (e.code ?? e.message)));
    req.end();
  });
  (async () => {
    let arrived = 0;
    const server = http.createServer((q, s) => {
      arrived++;
      if (q.url === '/login') s.setHeader('Set-Cookie', 'sid=1; Path=/');
      s.end();
    });
    const dropping = net.createServer((s) => {
      s.once('data', () => { arrived++; s.destroy(); });
    });
    const gone = net.createServer();
    for (const s of [server, dropping, gone]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const deadPort = gone.address().port;
    await new Promise((r) => gone.close(r));
    const jar = new CookieJar();
    const agent = new HttpCookieAgent({ cookies: { jar } });
    const raw = (port) => ['Host', '127.0.0.1:' + port, 'x-a', '1'];
    console.log('login', await call({ port: server.address().port, agent, method: 'POST', path: '/login' }), arrived);
    console.log('no listener', await call({ port: deadPort, agent, headers: raw(deadPort) }));
    const before = arrived;
    console.log('dropped', await call({ port: dropping.address().port, agent, headers: raw(dropping.address().port) }), arrived - before);
    // On the instance: tough-cookie 4 makes its own sync methods, past a subclass's.
    jar.getCookiesSync = () => { throw new Error('jar down'); };
    const port = server.address().port;
    for (const [name, headers] of [['jar down, raw', raw(port)], ['jar down, object', { 'x-a': '1' }]]) {
      const was = arrived;
      console.log(name, await call({ port, agent, headers }), arrived - was);
    }
    server.close();
    dropping.close();
    clearInterval(alive);
  })();
`;

const NODE = [
  'login 200 1',
  'no listener error ECONNREFUSED',
  'dropped error ECONNRESET 1',
  'jar down, raw error jar down 0',
  'jar down, object error jar down 0',
].join('\n');

describe('http-cookie-agent re-rendering raw array headers under faults: rifty against Node 24', () => {
  for (const tree of ['v9', 'v6']) {
    it(`${tree}: loud, as Node`, async () => {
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
