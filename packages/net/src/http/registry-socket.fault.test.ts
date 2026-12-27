import { createServer } from 'node:http';
import { connectHttpTls } from '@riftydev/io';
import { afterAll, beforeAll, expect, it } from 'vitest';
import '../register-builtins.ts';
import https from '../https.ts';
import net from '../net.ts';
import { allocateEphemeralPort, registerPort, unregisterPort } from '../registry.ts';
import { installHttpRegistry } from './registry-route.ts';
import { Socket } from './socket.ts';

const host = 'registry.test';
const hits: string[] = [];
let closed: () => void;
const server = createServer(async (req, res) => {
  hits.push(req.url!);
  if (req.url === '/redirect') return res.writeHead(302, { location: '/outside' }).end();
  if (req.url === '/stall') {
    res.on('close', () => closed());
    return res.write('body');
  }
  const body = [];
  for await (const chunk of req) body.push(chunk);
  res.end(Buffer.concat(body));
});
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('missing port');
  installHttpRegistry(
    JSON.stringify({ origin: 'https://registry.test', base: `http://127.0.0.1:${addr.port}` }),
  );
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
function open(options: object = {}) {
  const socket = connectHttpTls!({ host, port: 443, ...options });
  if (!(socket instanceof Socket)) throw Error('expected registry socket');
  return socket;
}
const start = 'GET / HTTP/1.1\r\nHost: registry.test\r\n';
const post = 'POST /-/npm/v1/security/audit HTTP/1.1\r\nHost: registry.test\r\n';
const end = '\r\n\r\n';
it('never changes target, trust settings or protocol', () => {
  expect(() => open({ servername: 'other.test' })).toThrow(/servername/);
  expect(() => open({ ALPNProtocols: ['http/1.1', 'h2'] })).toThrow(/ALPNProtocols/);
  expect(() => open({ rejectUnauthorized: false })).toThrow(/rejectUnauthorized/);
  expect(() => open({ ca: 'test' })).toThrow(/ca/);
});
it.each([
  ['CONNECT', `CONNECT x:80 HTTP/1.1${end}`],
  ['HTTP2', `PRI * HTTP/2.0${end}`],
  ['HTTP1.1', 'SSH-2.0-client\r\n'],
  ['host', `${start.replace(host, 'other.test')}\r\n`],
  ['host', `${start.replace(host, 'registry.test:8443')}\r\n`],
  ['host', `${start}Host: registry.test:443${end}`],
  ['upgrade', `${start}Connection: upgrade${end}`],
  ['expect', `${post}Expect: 100-continue${end}`],
  ['pipelining', `${start}\r\n${start}\r\n`],
  ['headers', `${start} invalid: name${end}`],
  ['headerSize', start + 'a'.repeat(16384)],
  ['content-length', `${post}Transfer-Encoding: chunked\r\nContent-Length: 1${end}`],
  ['content-length', `${post}Content-Length: 1\r\nContent-Length: 1${end}`],
  ['uploadSize', `${post}Content-Length: 16777217${end}`],
  ['chunkSize', `${post}Transfer-Encoding: chunked${end}z\r\n`],
  ['trailers', `${post}Transfer-Encoding: chunked${end}0\r\nAuthorization: x${end}`],
  ['credentials', `${start.replace('GET', 'PUT')}\r\n`],
  ['credentials', `${post.replace('/-/npm/v1/security/audit', '/login')}\r\n`],
  ...['Authorization', 'proxy-authorization', 'COOKIE', 'npm-otp'].map(
    (key) => ['credentials', `${start + key}: secret${end}`] as const,
  ),
] as const)('refuses %s before dispatch', async (feature, request) => {
  const before = hits.length;
  const s = open();
  const events: string[] = [];
  s.on('error', (e) => events.push((e as Error).message));
  const closed = new Promise((resolve) => s.once('close', resolve));
  s.write(request);
  expect(await closed).toBe(true);
  expect(events).toHaveLength(1);
  expect(events[0]).toContain(feature);
  expect(hits).toHaveLength(before);
});
it('redirect never reaches its destination', async () => {
  const s = open();
  const error = new Promise((resolve) => s.once('error', resolve));
  s.write(`${start.replace(' / ', ' /redirect ')}\r\n`);
  expect(await error).toMatchObject({ feature: 'http.registry.redirect' });
  expect(hits).not.toContain('/outside');
});
it('fragmented chunk frames, drain and local half-close', async () => {
  const socket = open({ highWaterMark: 1 });
  const response: Buffer[] = [];
  socket.on('data', (b) => response.push(Buffer.from(b as Uint8Array)));
  const done = new Promise((resolve, reject) =>
    socket.once('close', resolve).once('error', reject),
  );
  const drain = new Promise<void>((resolve) => socket.once('drain', () => resolve()));
  expect(socket.write(post)).toBe(false);
  await drain;
  for (const c of `Transfer-Encoding: chunked${end}3\r\none\r\n3\r\ntwo\r\n0${end}`)
    socket.write(c);
  socket.end();
  expect(await done).toBe(false);
  expect(Buffer.concat(response).toString().split(end)[1]).toBe('onetwo');
});
it('timeout does not destroy, destroy aborts the active body and closes once', async () => {
  const socket = open();
  const peerClosed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const done = new Promise((resolve) => socket.once('close', resolve));
  const first = new Promise((resolve) => socket.once('readable', resolve));
  socket.write(`${start.replace(' / ', ' /stall ')}\r\n`);
  await first;
  await new Promise<void>((resolve) => socket.setTimeout(5, resolve));
  expect(socket.destroyed).toBe(false);
  socket.destroy();
  expect(await done).toBe(false);
  await peerClosed;
});

it('exposes transport readiness without claiming a peer or TLS handshake', async () => {
  const s = open({ ALPNProtocols: ['http/1.1'] });
  const events: string[] = [];
  for (const name of ['connect', 'ready', 'secureConnect']) s.on(name, () => events.push(name));
  await new Promise((resolve) => s.once('secureConnect', resolve));
  expect(events).toEqual(['connect', 'ready', 'secureConnect']);
  expect(s).not.toHaveProperty('remoteAddress');
  expect(s).not.toHaveProperty('alpnProtocol');
  expect(() => Reflect.get(s, 'authorized')).toThrow(/authorized/);
  expect(() => Reflect.get(s, 'getPeerCertificate').call(s)).toThrow(/getPeerCertificate/);
  expect(() => Reflect.get(s, 'getCipher').call(s)).toThrow(/getCipher/);
  s.destroy();
});

// Node: false until the handshake, then true for good, a plain property. Here the browser checks the
// certificate with the first request and tells by its answer: in between nobody knows.
const UNKNOWN = 'tls.TLSSocket.authorized';
const TOLD = { writable: true, enumerable: true, configurable: true };
const authorized = (socket: object) => Object.getOwnPropertyDescriptor(socket, 'authorized');
it('tls.connect: authorized is false, refused from secureConnect to the first answer, then true', async () => {
  const s = open();
  expect(authorized(s)).toEqual({ value: false, ...TOLD });
  await new Promise((resolve) => s.once('secureConnect', resolve));
  expect(() => Reflect.get(s, 'authorized')).toThrow(UNKNOWN);
  const seen: unknown[] = [];
  s.once('data', () => seen.push(authorized(s)));
  // Bytes of the program's own are no answer.
  s.push(Buffer.alloc(0));
  expect(() => Reflect.get(s, 'authorized')).toThrow(UNKNOWN);
  const closed = new Promise((resolve) => s.once('close', resolve));
  s.write(`${start}Connection: close${end}`);
  await closed;
  expect([...seen, authorized(s)]).toEqual(Array(2).fill({ value: true, ...TOLD }));
});

it('tls.connect: a request the browser refused, a socket that never connected: not authorized', async () => {
  const failed = open();
  const error = new Promise((resolve) => failed.once('error', resolve));
  failed.write(`${start.replace(' / ', ' /redirect ')}\r\n`);
  await error;
  expect(() => Reflect.get(failed, 'authorized')).toThrow(UNKNOWN);
  const never = open();
  never.destroy();
  expect(authorized(never)).toEqual({ value: false, ...TOLD });
});

it.each(['/', '/redirect'])('https.get %s: authorized with the response only', async (path) => {
  const seen: unknown[] = [];
  let socket: object | undefined;
  await new Promise<void>((resolve) => {
    https
      .get(`https://${host}${path}`, (res) => {
        seen.push(authorized(res.socket as object));
        res.resume();
        res.on('end', () => resolve());
      })
      .on('error', () => resolve())
      .on('socket', (s) => {
        socket = s as object;
        seen.push(authorized(socket));
        queueMicrotask(() => {
          expect(() => Reflect.get(socket as object, 'authorized')).toThrow(UNKNOWN);
          seen.push('unknown');
        });
      });
  });
  const no = { value: false, ...TOLD };
  const yes = { value: true, ...TOLD };
  if (path === '/') expect([...seen, authorized(socket!)]).toEqual([no, 'unknown', yes, yes]);
  else {
    expect(seen).toEqual([no, 'unknown']);
    expect(() => Reflect.get(socket!, 'authorized')).toThrow(UNKNOWN);
  }
});

it('a plain socket has no authorized, before and after an answer', async () => {
  const port = allocateEphemeralPort();
  registerPort(port, () => new Response('ok'));
  const s = net.connect(port) as Socket;
  const closed = new Promise((resolve) => s.once('close', resolve));
  s.resume();
  s.write(`GET / HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close${end}`);
  await closed;
  unregisterPort(port);
  expect([s.bytesRead! > 0, 'authorized' in s]).toEqual([true, false]);
});

it.each([true, false])('cancel before readiness (already aborted %s)', async (preAborted) => {
  const before = hits.length;
  const controller = new AbortController();
  if (preAborted) controller.abort();
  const s = open({ signal: controller.signal });
  const events: unknown[] = [];
  s.on('secureConnect', () => events.push('connected'));
  s.on('error', (e) => events.push((e as Error).name));
  const done = new Promise<void>((resolve) =>
    s.on('close', (...args: unknown[]) => {
      events.push(args);
      if (args.length) resolve();
    }),
  );
  if (!preAborted) controller.abort();
  await done;
  expect(events).toEqual(preAborted ? ['AbortError', [], [true]] : ['AbortError', [true]]);
  expect(hits).toHaveLength(before);
});

it('the end of an incomplete request cannot dispatch', async () => {
  const before = hits.length;
  const s = open();
  const failed = new Promise((resolve) => s.once('error', resolve));
  s.end(`${post}Content-Length: 8${end}partial`);
  expect(await failed).toMatchObject({ feature: 'http.registry.socket.incomplete' });
  expect(hits).toHaveLength(before);
});

it('a ClientRequest over a standalone socket needs the parser file', async () => {
  const before = hits.length;
  const socket = open();
  const closed = new Promise((resolve) => socket.once('close', resolve));
  const request = https.get({ host, port: 443, createConnection: () => socket });
  const refused = new Promise((resolve) => request.once('error', resolve));
  expect(await refused).toMatchObject({ feature: 'http.HTTPParser' });
  expect(await closed).toBe(false);
  expect(hits).toHaveLength(before);
});
