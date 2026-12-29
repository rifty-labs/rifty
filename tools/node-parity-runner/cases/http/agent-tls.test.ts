import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
/**
 * https over a real TLS handshake, offline: a test-time CA (`test-tls-ca.ts`) signs
 * the host's https server certificate. Node trusts it through `NODE_EXTRA_CA_CERTS`
 * (its process starts with it); rifty's egress is the host fetch (undici) in this
 * thread, already started, so the same CA joins this thread's default store
 * (`tls.setDefaultCACertificates`: per thread, what `NODE_EXTRA_CA_CERTS` adds at start).
 * The target is `os.hostname()`: it resolves on the host, and is no loopback name,
 * so rifty routes it to the fetch egress (to a loopback one it speaks TLS itself).
 * Lowercased: rows other than the case row stay independent of the machine's name.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type Server, createServer } from 'node:https';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { TLSSocket, getCACertificates, setDefaultCACertificates } from 'node:tls';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';
import { makeCa } from './test-tls-ca.ts';

const host = hostname().toLowerCase();
let trusted: Server;
let untrusted: Server;
let ip: string;
let dir: string;
const upgraded: Duplex[] = [];
const restore = { env: process.env.NODE_EXTRA_CA_CERTS, ca: getCACertificates('default') };

async function serve(key: string, cert: string): Promise<Server> {
  const server = createServer({ key, cert }, (req, res) =>
    res.end(
      `${req.method} ${req.url} sni=${String((req.socket as { servername?: unknown }).servername)}`,
    ),
  );
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.on('error', () => {});
    upgraded.push(socket);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  return server;
}
const port = (server: Server): number => (server.address() as { port: number }).port;

beforeAll(async () => {
  await lookup(host); // throws when the host's own name does not resolve: the rows need it
  const found = Object.values(networkInterfaces())
    .flat()
    .find((info) => info?.family === 'IPv4' && !info.internal)?.address;
  if (found === undefined) throw new Error('no non-loopback IPv4 interface');
  ip = found;
  const ca = makeCa('rifty parity test CA');
  const leaf = ca.leaf([host]);
  const stranger = makeCa('rifty parity untrusted CA').leaf([host]);
  trusted = await serve(leaf.keyPem, leaf.certPem);
  untrusted = await serve(stranger.keyPem, stranger.certPem);
  dir = mkdtempSync(join(tmpdir(), 'rifty-tls-'));
  writeFileSync(join(dir, 'ca.pem'), ca.certPem);
  process.env.NODE_EXTRA_CA_CERTS = join(dir, 'ca.pem');
  setDefaultCACertificates([...restore.ca, ca.certPem]);
});

afterAll(async () => {
  setDefaultCACertificates(restore.ca);
  if (restore.env === undefined) Reflect.deleteProperty(process.env, 'NODE_EXTRA_CA_CERTS');
  else process.env.NODE_EXTRA_CA_CERTS = restore.env;
  // `closeAllConnections` leaves them.
  for (const socket of upgraded) socket.destroy();
  for (const server of [trusted, untrusted]) {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** One request; prints the response or the error, then frees the agent's sockets. */
function cell(options: string, agent = 'https.globalAgent'): ParityCase {
  return {
    kind: 'http',
    code: `
      const https = require('node:https');
      const agent = ${agent};
      const req = https.get(${options}, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (body += d));
        res.on('end', () => {
          console.log(res.statusCode, body, 'globalAgent', req.agent === https.globalAgent);
          agent.destroy();
        });
      });
      req.on('error', (e) => {
        console.log('error', e.name, e.code, e.message);
        agent.destroy();
      });
    `,
  };
}
const at = (server: Server, path: string, extra = '', name = host) =>
  `{ host: ${JSON.stringify(name)}, port: ${port(server)}, path: '${path}', agent${extra} }`;

it('completes over TLS through new https.Agent()', async () => {
  const program = cell(at(trusted, '/agent'), 'new https.Agent()');
  const node = await runInNode(program);
  expect(node.trim()).toBe(`200 GET /agent sni=${host} globalAgent false`);
  expect(await runInRifty(program)).toBe(node);
});

it('completes over TLS through https.globalAgent (no agent option)', async () => {
  const program = cell(`'https://${host}:${port(trusted)}/global'`);
  const node = await runInNode(program);
  expect(node.trim()).toBe(`200 GET /global sni=${host} globalAgent true`);
  expect(await runInRifty(program)).toBe(node);
});

it('sends SNI = host by default: the server observes the name', async () => {
  const program = cell(at(trusted, '/sni'), 'new https.Agent({ keepAlive: true })');
  const node = await runInNode(program);
  expect(node.trim()).toBe(`200 GET /sni sni=${host} globalAgent false`);
  expect(await runInRifty(program)).toBe(node);
});

it("SNI keeps an options host's case in Node; the fetch URL lowercases it (declared)", async () => {
  const program = cell(at(trusted, '/case', '', host.toUpperCase()), 'new https.Agent()');
  const node = await runInNode(program);
  expect(node.trim()).toBe(`200 GET /case sni=${host.toUpperCase()} globalAgent false`);
  // WHATWG URL host is lowercase; the page fetch names the server by it. DNS names are case-blind.
  expect((await runInRifty(program)).trim()).toBe(`200 GET /case sni=${host} globalAgent false`);
});

it("servername '' on a request suppresses SNI in Node; rifty refuses it by name", async () => {
  const program = cell(at(trusted, '/nosni', ", servername: ''"), 'new https.Agent()');
  const node = await runInNode(program);
  expect(node.trim()).toBe('200 GET /nosni sni=false globalAgent false');
  expect(await runInRifty(program)).toMatch(
    /^error NotImplementedError undefined Not implemented: node:https\.servername /,
  );
});

it("servername '' on an Agent suppresses SNI in Node; rifty refuses it by name", async () => {
  const program = cell(at(trusted, '/nosni-agent'), "new https.Agent({ servername: '' })");
  const node = await runInNode(program);
  expect(node.trim()).toBe('200 GET /nosni-agent sni=false globalAgent false');
  expect(await runInRifty(program)).toMatch(
    /^error NotImplementedError undefined Not implemented: node:https\.Agent\.servername /,
  );
});

it('rejects a certificate from an untrusted CA', async () => {
  const program = cell(at(untrusted, '/untrusted'), 'new https.Agent()');
  const node = await runInNode(program);
  expect(node.trim()).toBe(
    'error Error UNABLE_TO_VERIFY_LEAF_SIGNATURE unable to verify the first certificate; if the root CA is installed locally, try running Node.js with --use-system-ca',
  );
  expect(await runInRifty(program)).toBe(node);
});

it('rejects a certificate whose names miss the host', async () => {
  const program = cell(at(trusted, '/mismatch', '', ip), 'new https.Agent()');
  const node = await runInNode(program);
  expect(node.trim()).toBe(
    `error Error ERR_TLS_CERT_ALTNAME_INVALID Hostname/IP does not match certificate's altnames: IP: ${ip} is not in the cert's list:`,
  );
  expect(await runInRifty(program)).toBe(node);
});

/**
 * For the 101: a rifty program's worker counts an opening `WebSocket` (`installHostAsyncKeepalive`),
 * this runner's realm has none of that and would end the program first.
 */
const WAITS = 'const waits = setTimeout(() => {}, 20_000);';
/** What a program sees of the socket's life, `print`ed: rifty's log is Node's. */
const life: [string, string][] = [
  [
    "an agent that answers from tls.connect's callback",
    `const agent = new https.Agent();
    agent.createConnection = (options, done) => {
      const s = tls.connect(options, () => { print('callback'); done(null, s); });
      if (!s.secureConnecting) done(null, s);
    };
    https.get({ ...to, agent }, answered);`,
  ],
  [
    "a request's own createConnection that answers from tls.connect's callback",
    `https.get({ ...to, createConnection: (options, done) => {
      const s = tls.connect(options, function () { print('callback', this === s); done(null, s); });
    } }, answered);`,
  ],
  ...['agent.createConnection', "(o) => als.run('factory', () => create(o))"].flatMap((create) =>
    [1, 2].map((maxSockets): [string, string] => [
      `the store each listener reads: ${create}, maxSockets ${maxSockets}`,
      `const agent = new https.Agent({ maxSockets: ${maxSockets} });
      const create = agent.createConnection.bind(agent);
      agent.createConnection = ${create};
      const log = { A: [], B: [] };
      let left = 2;
      for (const id of ['A', 'B']) als.run(id, () => {
        const told = (name) => log[id].push(name + ':' + als.getStore());
        const req = https.get({ ...to, agent, headers: { Connection: 'close' } }, (res) => {
          told('response');
          res.resume();
        });
        req.on('socket', (s) => { told('socket'); s.on('secureConnect', () => told('secureConnect')); });
        req.on('close', () => { if (!--left) print(JSON.stringify(log)); });
      });`,
    ]),
  ),
  ...['', 'req.destroy()', 'req.abort()', 's.destroy()', "req.destroy(new Error('stop'))"].map(
    (stop): [string, string] => [
      `at secureConnect: ${stop || 'nothing'}`,
      `const req = https.request({ ...to, agent: false, method: 'POST' }, answered);
      for (const name of ['finish', 'abort', 'close']) req.on(name, () => print(name));
      req.on('error', (e) => print('error', e.code || e.message));
      req.on('socket', (s) => s.once('secureConnect', () => { print('secureConnect'); ${stop}; }));
      req.write('x', (e) => print('written', { ...e }, e?.message));
      req.end(() => print('ended'));`,
    ],
  ),
  ...['claimed', 'unclaimed'].map((how): [string, string] => [
    `wss: ${how} upgrade`,
    `${WAITS}
    const show = (s) => ['authorized', 'authorizationError', 'secureConnecting', 'encrypted'].map((k) => s[k]);
    const req = https.get({ ...to, agent: false, headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    } });
    req.on('error', (e) => print('error', e.code));
    req.on('close', () => { print('close', show(req.socket)); clearTimeout(waits); });
    ${
      how === 'claimed'
        ? "req.on('upgrade', (res, s) => { print(show(s), typeof s.getPeerCertificate, typeof s.getCipher); s.destroy(); });"
        : ''
    }`,
  ]),
  ...['connect', 'secureConnect'].map((event): [string, string] => [
    `a socket of its own, awaited at ${event}`,
    `(async () => {
      const s = tls.connect(to);
      s.on('close', () => print('close', s.secureConnecting));
      await once(s, '${event}');
      print(s.secureConnecting);
      s.on('secureConnect', () => { print('secureConnect'); s.destroy(); });
      if (!s.secureConnecting) s.destroy();
    })();`,
  ]),
  ...[
    "req.write('x', (e) => print('written', e?.code, als.getStore())); req.end(ended);",
    "req.end('x', ended); req.destroy();",
  ].map((send): [string, string] => [
    `the first write at secureConnect: ${send}`,
    `als.run('request', () => {
      const req = https.request({ ...to, agent: false, method: 'POST' }, answered);
      req.on('error', (e) => print('error', e.code, als.getStore()));
      const ended = () => print('ended', als.getStore());
      req.on('socket', (s) => s.on('secureConnect', () => als.run('send', () => { ${send} })));
    });`,
  ]),
  ...['process.nextTick(end)', 'queueMicrotask(end)', 'end()'].flatMap((how) =>
    ['s.destroy()', "s.destroy(new Error('stop'))"].map((stop): [string, string] => [
      `a socket of its own, a write waiting for the handshake, ${stop} by ${how}`,
      `const s = tls.connect(to, () => print('callback'));
      s.on('error', (e) => print('error', e.code || e.message));
      s.on('close', () => print('close'));
      const end = () => { ${stop}; };
      s.on('connect', () => ${how});
      als.run('write', () => s.write('GET / HTTP/1.1\\r\\nHost: ' + to.host + '\\r\\n\\r\\n', (e) => print('written', e?.code, als.getStore())));`,
    ]),
  ),
  [
    'a socket of its own, destroyed at connect',
    `const s = tls.connect(to, () => print('callback'));
    s.on('connect', () => { print('connect'); s.destroy(); });
    s.on('close', () => print('close', s.secureConnecting));`,
  ],
];
const lives = (body: string): ParityCase => ({
  kind: 'http',
  code: `
      const https = require('node:https');
      const tls = require('node:tls');
      const { once } = require('node:events');
      const als = new (require('node:async_hooks').AsyncLocalStorage)();
      const to = { host: ${JSON.stringify(host)}, servername: ${JSON.stringify(host)}, port: ${port(trusted)} };
      const print = (...told) => console.log(...told);
      const answered = (res) => { print('response', res.statusCode); res.resume(); };
      ${body}
    `,
});
it.each(life)("the socket's life: %s", async (_name, body) => {
  const program = lives(body);
  const node = await runInNode(program);
  expect(node).not.toBe('');
  expect(await runInRifty(program)).toBe(node);
});

it("npm's agent-base 7.1.4 whose connect() resolves in tls.connect's listener is answered", async () => {
  const program: ParityCase = {
    ...lives(`const { Agent } = require('agent-base');
    class Waits extends Agent {
      connect(req, options) {
        return new Promise((resolve, reject) => {
          const s = tls.connect(options, () => { print('callback'); resolve(s); });
          s.once('error', reject);
        });
      }
    }
    https.get({ ...to, agent: new Waits() }, answered);`),
    setup: {
      files: npmTreeFiles(new URL('../../fixtures/npm/npm-agents/', import.meta.url), 'tree'),
    },
  };
  const node = await runInNode(program);
  expect(node).toBe('callback\nresponse 200\n');
  expect(await runInRifty(program)).toBe(node);
});

it("every method tls.TLSSocket adds is refused by name on a request's socket, an upgraded one and tls.connect's", async () => {
  const names = Object.getOwnPropertyNames(TLSSocket.prototype).filter(
    (name) => name !== 'constructor' && !name.startsWith('_'),
  );
  const told = await runInRifty(
    lives(`${WAITS}
    const names = ${JSON.stringify(names)};
    const tell = (s) => print(names.filter((name) => {
      try { s[name](); } catch (e) { return e.feature !== 'tls.TLSSocket.' + name; }
      return true;
    }).join() || 'all by name');
    https.get({ ...to, agent: false }, (res) => { tell(res.socket); res.resume(); });
    https.get({ ...to, agent: false, headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    } }).on('upgrade', (res, s) => { tell(s); s.destroy(); clearTimeout(waits); });
    const own = tls.connect(to, () => { tell(own); own.destroy(); });`),
  );
  expect(names.length).toBeGreaterThan(15);
  expect(told).toBe('all by name\n'.repeat(3));
});

it("a tracer's connect: the answer finds the handshake over, and authorized true", async () => {
  const traced: ParityCase = {
    kind: 'http',
    code: `
      const https = require('node:https');
      const net = require('node:net');
      const { connect } = net.Socket.prototype;
      net.Socket.prototype.connect = function (...args) { return connect.apply(this, args); };
      const options = { host: '${host}', servername: '${host}', port: ${port(trusted)}, path: '/' };
      const ask = () => new Promise((resolve, reject) => https.get(options, (res) => {
        const { authorized, secureConnecting } = res.socket;
        res.resume().on('end', () => resolve(authorized + ' ' + secureConnecting));
      }).on('error', reject));
      (async () => {
        const seen = {};
        for (let i = 0; i < 40; i++) { const said = await ask(); seen[said] = (seen[said] ?? 0) + 1; }
        // The rows share the realm.
        net.Socket.prototype.connect = connect;
        console.log(JSON.stringify(seen));
        https.globalAgent.destroy();
      })();
    `,
  };
  expect(await runInNode(traced)).toBe('{"true false":40}\n');
  expect(await runInRifty(traced)).toBe('{"true false":40}\n');
});

it('a refused connect option gives no secureConnect before its error', async () => {
  const told = await runInRifty(
    lives(`https.get({ ...to, agent: false, rejectUnauthorized: false })
      .on('socket', (s) => s.on('secureConnect', () => print('secureConnect')))
      .on('error', (e) => print(e.feature));`),
  );
  expect(told).toBe('node:https.rejectUnauthorized\n');
});
