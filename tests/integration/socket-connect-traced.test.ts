/**
 * A tracer wraps `net.Socket.prototype.connect` and calls the platform's: every request to a server of the
 * program ends as without it, what rifty refuses by name too (`backlog/net/own-connection-to-own-server.md`),
 * so this compares rifty with itself. What Node answers: parity `http/socket-connect-replaced`.
 */
import '@riftydev/net/register-builtins';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { pemKeys } from '../../tools/node-parity-runner/cases/crypto/pem-keys.ts';

const PROGRAM = `
  const http = require('node:http');
  const net = require('node:net');
  const server = http.createServer(async (req, res) => {
    let body = '';
    try { for await (const chunk of req) body += chunk; } catch { return; }
    res.end([req.method, req.url, body].join(' '));
  });
  server.on('upgrade', (req, socket) => socket.end('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\\r\\n\\r\\n'));
  class Wired extends http.Agent { createConnection(options, done) { return net.connect(options, done); } }
  class Placed extends http.Agent { createConnection({ port, host }) { return net.connect(port, host); } }
  class Later extends http.Agent {
    createConnection({ port, host }, done) { const socket = net.connect({ port, host }); socket.once('connect', () => done(null, socket)); }
  }
  class Base extends http.Agent { createConnection(options, done) { return super.createConnection(options, done); } }
  const ways = {
    'no agent': () => ({ agent: false }),
    'net.connect(options)': () => ({ agent: new Wired() }),
    'net.connect(port, host)': () => ({ agent: new Placed() }),
    'connected first': () => ({ agent: new Later() }),
    super: () => ({ agent: new Base() }),
    'keep-alive': () => ({ agent: new Wired({ keepAlive: true }) }),
    'createConnection, options': () => ({ createConnection: (options) => net.connect(options) }),
    'createConnection, port': () => ({ createConnection: ({ port, host }) => net.connect(port, host) }),
    'new Socket': () => ({ createConnection: ({ port, host }) => new net.Socket().connect(port, host) }),
  };
  const asks = {
    get: [{}],
    post: [{ method: 'POST' }, 'body'],
    'get with a body': [{ headers: { 'Content-Length': 4 } }, 'body'],
    'get, written': [{}, null, (req) => { req.write('bo'); req.end('dy'); }],
    expect: [{ method: 'POST', headers: { Expect: '100-continue', 'Content-Length': 4 } }, null, (req) => req.on('continue', () => req.end('body'))],
    'dotted path': [{ path: '/a/../b' }],
    ws: [{ headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } }],
    CONNECT: [{ method: 'CONNECT', path: 'far:443' }],
  };
  const ask = (port, own, [options, body, go]) => new Promise((resolve) => {
    setTimeout(resolve, 400, 'no end');
    const req = http.request({ host: '127.0.0.1', port, path: '/p', ...options, ...own });
    req.on('error', (error) => resolve([error.name, error.code, error.message].join(' ')));
    req.on('response', async (res) => {
      let text = '';
      for await (const chunk of res) text += chunk;
      resolve(res.statusCode + ' ' + text);
    });
    req.on('upgrade', (res, socket) => { resolve('upgrade ' + res.statusCode); socket.destroy(); });
    if (go) go(req); else req.end(body);
  });
  const { connect } = net.Socket.prototype;
  let seen = 0;
  const all = async (port) => {
    seen = 0;
    const answers = Object.entries(ways).flatMap(([way, own]) =>
      Object.entries(asks).map(async ([name, it]) => [way + ', ' + name, await ask(port, own(), it)]));
    const shared = net.connect(port, '127.0.0.1');
    for (const name of ['first', 'second'])
      answers.push(ask(port, { createConnection: () => shared }, asks.get).then((it) => ['one socket, ' + name, it]));
    return { answers: Object.fromEntries(await Promise.all(answers)), seen };
  };
  exports.run = async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const plain = await all(port);
    net.Socket.prototype.connect = function (...args) { seen++; return connect.apply(this, args); };
    try {
      const traced = await all(port);
      net.Socket.prototype.connect = connect;
      return { plain, traced, after: await all(port) };
    } finally {
      net.Socket.prototype.connect = connect;
      server.close();
    }
  };
`;
interface Answers {
  readonly answers: Record<string, string>;
  readonly seen: number;
}

it('a traced request ends as one without the tracer', async () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/package.json': '{}', '/work/main.js': PROGRAM });
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  const { run } = loader.require('./main.js', '/work/x.js') as {
    run(): Promise<Record<'plain' | 'traced' | 'after', Answers>>;
  };
  const { plain, traced, after } = await run();
  expect(plain.answers).toMatchObject({
    'no agent, get': '200 GET /p ',
    'net.connect(options), post': '200 POST /p body',
    'no agent, ws': 'upgrade 101',
    'one socket, first': '200 GET /p ',
    'one socket, second': expect.stringContaining('http.ClientRequest.onSocket'),
  });
  expect(traced.answers).toEqual(plain.answers);
  // One connection a request, seen once.
  expect(traced.seen).toBe(73);
  expect(after).toEqual({ answers: plain.answers, seen: 0 });
});

const OVER_ONE = `
  const net = require('node:net');
  const tls = require('node:tls');
  const { connect } = net.Socket.prototype;
  exports.run = async ({ key, cert, ca }) => {
    const server = tls.createServer({ key, cert }, (peer) => peer.on('data', (data) => peer.end('heard ' + data)));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    let asked = 0;
    net.Socket.prototype.connect = function (...args) { asked++; return connect.apply(this, args); };
    try {
      const socket = new net.Socket();
      const secure = tls.connect({ socket, ca, servername: 'agent1' });
      const byTls = asked;
      socket.connect(server.address().port, '127.0.0.1');
      await new Promise((resolve, reject) => secure.once('secureConnect', resolve).once('error', reject));
      const { authorized } = secure;
      secure.write('hello');
      let answer = '';
      for await (const chunk of secure) answer += chunk;
      return { byTls, asked, authorized, answer, overIt: socket.bytesWritten > 100 && socket.bytesRead > 100 };
    } finally {
      net.Socket.prototype.connect = connect;
      server.close();
    }
  };
`;

it('does not ask it for TLS over a socket the program has, and speaks over that socket', async () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/package.json': '{}', '/work/main.js': OVER_ONE });
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  const { run } = loader.require('./main.js', '/work/x.js') as {
    run(pair: Record<string, string | undefined>): Promise<unknown>;
  };
  const [key, cert, ca] = Object.values(pemKeys('agent1-key', 'agent1-cert', 'ca1-cert'));
  // As Node v24.16.0 answers. The one call is the program's own.
  expect(await run({ key, cert, ca })).toEqual({
    byTls: 0,
    asked: 1,
    authorized: true,
    answer: 'heard hello',
    overIt: true,
  });
});
