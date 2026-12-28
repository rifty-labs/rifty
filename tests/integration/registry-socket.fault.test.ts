import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { promisify } from 'node:util';
import { Client } from 'undici-pnpm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { NODE_NETWORK_FETCH, connectHttpTls, realmRecord } from '../../packages/io/src/index.ts';
import https from '../../packages/net/src/https.ts';
import { installHttpRegistry } from '../../packages/net/src/index.ts';
import '../../packages/net/src/register-builtins.ts';
import { createNodeNetworkTransport } from '../../packages/runtime-js/src/builtins/fetch/install.ts';
import { openCommandHttp } from '../../packages/runtime-js/src/internal/command-http.ts';
import { activeRefs } from '../../packages/runtime-js/src/internal/event-loop-keepalive.ts';

const host = 'registry.test';
const local = '127.0.0.1';
let port: number;
const signals: AbortSignal[] = [];
let handed: RequestInit['headers'];
const server = createServer((req, res) => {
  if (req.url === '/held') return;
  if (req.url === '/reset-content') return res.writeHead(205).end();
  if (req.url === '/zero') return res.writeHead(200, { 'content-length': '00' }).end();
  if (req.url === '/large') return res.end(Buffer.alloc(256 * 1024, 65));
  res.end(req.url);
});
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, local, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing port');
  port = address.port;
  installHttpRegistry(
    JSON.stringify({ origin: `https://${host}`, base: `http://${local}:${port}` }),
  );
  Object.defineProperty(realmRecord, NODE_NETWORK_FETCH, {
    configurable: true,
    value: createNodeNetworkTransport((url, init) => {
      signals.push(init!.signal!);
      handed = init!.headers;
      return fetch(url, init);
    }),
  });
});
afterAll(() => {
  Reflect.deleteProperty(realmRecord, NODE_NETWORK_FETCH);
  server.closeAllConnections();
  server.close();
});

function registry(...args: unknown[]) {
  return connectHttpTls!(...args) as tls.TLSSocket;
}

function trace(socket: tls.TLSSocket, signal: AbortController, cancelAt: string) {
  const events: string[] = [];
  for (const name of ['connect', 'ready', 'secureConnect']) {
    socket.on(name, () => {
      events.push(name);
      if (name === cancelAt) signal.abort();
    });
  }
  socket.on('error', (err) => events.push(err.name));
  return new Promise<string[]>((resolve) => socket.on('close', () => resolve(events)));
}

// Abort at TCP readiness, before the local listener would need to speak TLS.
it.each(['connect', 'ready'])('abort at %s suppresses secureConnect', async (event) => {
  const a = new AbortController();
  const b = new AbortController();
  const expected = await trace(tls.connect({ host: local, port, signal: a.signal }), a, event);
  expect(expected).toEqual(['connect', 'ready', 'AbortError']);
  expect(await trace(registry({ host, port: 443, signal: b.signal }), b, event)).toEqual(expected);
});

it.each(['options', 'override'])('TLS uses the effective host and port (%s)', async (shape) => {
  function args(name: string, number: number, signal: AbortSignal) {
    return shape === 'options'
      ? [number, { host: name, signal }]
      : [1, '127.0.0.2', { host: name, port: number, signal }];
  }
  const a = new AbortController();
  const b = new AbortController();
  const expected = await trace(
    Reflect.apply(tls.connect, tls, args(local, port, a.signal)),
    a,
    'connect',
  );
  expect(expected[0]).toBe('connect');
  expect(await trace(registry(...args(host, 443, b.signal)), b, 'connect')).toEqual(expected);
});
it.each([{ host: 'other.test' }, { port: 8443 }])(
  'a TLS override selects its own target, never the mapped registry %j',
  async (options) => {
    const socket = registry(443, host, options);
    const failed = new Promise((resolve) => socket.once('error', resolve));
    socket.end(get('/one', `${options.host ?? host}:${options.port ?? 443}`));
    expect(await failed).toMatchObject({ code: 'ENOTFOUND', hostname: options.host ?? host });
  },
);
it.each([{ highWaterMark: -1 }, { signal: false }, { ALPNProtocols: 123 }])(
  'TLS argument validation %j',
  (options) => {
    function outcome(connect: () => tls.TLSSocket) {
      try {
        connect()
          .on('error', () => {})
          .destroy();
        return 'accepted';
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        return [e.name, e.code, e.message];
      }
    }
    const expected = outcome(() =>
      Reflect.apply(tls.connect, tls, [{ host: local, port, ...options }]),
    );
    expect(outcome(() => registry({ host, port: 443, ...options }))).toEqual(expected);
  },
);

const get = (path: string, authority = host) =>
  `GET ${path} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`;
async function pair(socket: net.Socket, path: string, authority: string) {
  let bytes = '';
  const done = new Promise<void>((resolve, reject) =>
    socket.on('close', () => resolve()).on('error', reject),
  );
  socket.on('data', (part) => {
    bytes += part.toString();
    if (socket.writableEnded) return;
    if (path === '/zero' && bytes.endsWith('\r\n\r\n')) {
      setImmediate(() => {
        if (!socket.destroyed) socket.end(get('/two'));
      });
    } else if (bytes.endsWith('/one')) socket.end(get('/two'));
  });
  socket.write(get(path, authority));
  await done;
  return [bytes.match(/HTTP\/1.1 200/g)?.length, bytes.endsWith('/two')];
}

it.each([
  ['/one', host],
  ['/one', `${host}:443`],
  ['/zero', host],
] as const)(
  'a second request with end from the first response (%s, %s)',
  async (path, authority) => {
    const expected = await pair(net.connect(port, local), path, authority);
    expect(expected).toEqual([2, true]);
    expect(await pair(registry(443, host), path, authority)).toEqual(expected);
  },
);

it('keep-alive holds one loop reference and cancels only the active exchange', async () => {
  const expected = await pair(net.connect(port, local), '/one', host);
  const baseline = activeRefs();
  // libuv's connect request holds the loop past `unref()`: Node hears 'connect', then exits.
  const unheld = `require('net').connect(${port}, '${local}', () => console.log('connect')).unref()`;
  const node = await promisify(execFile)(process.execPath, ['-e', unheld], { timeout: 10_000 });
  expect(node.stdout).toBe('connect\n');
  const socket = registry(443, host);
  expect(activeRefs()).toBe(baseline + 1);
  socket.unref().unref();
  expect(activeRefs()).toBe(baseline + 1);
  await once(socket, 'connect');
  expect(activeRefs()).toBe(baseline);
  socket.ref().ref();
  const before = signals.length;
  const actual = await pair(socket, '/one', host);
  expect(activeRefs()).toBe(baseline);
  expect(signals[before]?.aborted).toBe(false);
  expect(actual).toEqual(expected);
  expect(new Set(signals.slice(before)).size).toBe(2);
});

it('process exit releases idle and in-flight sockets without callbacks into a later command', async () => {
  const baseline = activeRefs();
  const end = openCommandHttp();
  const idle = registry(443, host);
  const held = registry(443, host);
  try {
    const events: string[] = [];
    for (const socket of [idle, held])
      for (const name of ['data', 'end', 'error', 'close'])
        socket.on(name, () => events.push(name));
    const started = new Promise<void>((resolve) => server.once('request', () => resolve()));
    held.write(get('/held'));
    await started;
    const signal = signals.at(-1);
    expect(activeRefs()).toBe(baseline + 2);
    idle.unref();
    expect(activeRefs()).toBe(baseline + 1);
    end();
    expect(activeRefs()).toBe(baseline);
    expect(signal?.aborted).toBe(true);
    expect(held.destroyed && idle.destroyed).toBe(true);
    const next = openCommandHttp();
    try {
      expect(await pair(registry(443, host), '/one', host)).toEqual([2, true]);
      expect(events).toEqual([]);
    } finally {
      next();
    }
  } finally {
    end();
    idle.destroy();
    held.destroy();
  }
});

it('a paused reader can resume a large response under backpressure', async () => {
  async function read(socket: net.Socket) {
    socket.pause();
    socket.end(get('/large'));
    await new Promise<void>((resolve, reject) =>
      socket.once('readable', resolve).once('error', reject),
    );
    expect(socket.readableLength).toBeLessThan(256 * 1024);
    const chunks: Buffer[] = [];
    const done = new Promise<void>((resolve, reject) =>
      socket.on('close', () => resolve()).on('error', reject),
    );
    socket.on('data', (b) => chunks.push(b));
    socket.resume();
    await done;
    return Buffer.concat(chunks).toString().split('\r\n\r\n')[1];
  }
  const expected = await read(net.connect(port, local));
  expect(expected?.length).toBe(256 * 1024);
  expect(await read(registry({ host, port: 443, highWaterMark: 1 }))).toBe(expected);
});

it('Undici consumes a 205 before the next response on the same socket', async () => {
  async function run(client: Client) {
    let connections = 0;
    client.on('connect', () => connections++);
    const rows = [];
    try {
      for (const path of ['/reset-content', '/two']) {
        const response = await client.request({ method: 'GET', path, bodyTimeout: 1000 });
        rows.push([response.statusCode, await response.body.text()]);
      }
      return [connections, rows];
    } finally {
      await client.destroy();
    }
  }
  const expected = await run(new Client(`http://${local}:${port}`));
  expect(expected).toEqual([
    1,
    [
      [205, ''],
      [200, '/two'],
    ],
  ]);
  const client = new Client(`https://${host}`, {
    connect(_options, done) {
      const socket = registry(443, host);
      socket.once('secureConnect', () => done(null, socket));
    },
  });
  expect(await run(client)).toEqual(expected);
});

it.each(['abort', 'destroy', 'end then destroy', 'connect', 'ready'])(
  'pending writes cancelled at %s',
  async (action) => {
    async function run(connect: (signal: AbortSignal) => tls.TLSSocket) {
      const controller = new AbortController();
      const s = connect(controller.signal);
      const out: unknown[] = [];
      s.on('error', (e: NodeJS.ErrnoException) => out.push(e.code));
      const close = new Promise<void>((resolve) =>
        s.on('close', (failed) => {
          out.push(['close', failed]);
          resolve();
        }),
      );
      const inListener = action === 'connect' || action === 'ready';
      if (inListener) s.once(action, () => controller.abort());
      const written = new Promise<void>((resolve) => {
        const done = (e?: Error | null) => {
          out.push((e as NodeJS.ErrnoException)?.code);
          resolve();
        };
        if (action === 'end then destroy') s.end(get('/one'), done);
        else s.write(get('/one'), done);
      });
      if (action === 'abort') controller.abort();
      else if (!inListener) s.destroy();
      await Promise.all([close, written]);
      return out;
    }
    const expected = await run((signal) => tls.connect({ port, host: local, signal }));
    const before = signals.length;
    expect(await run((signal) => registry({ port: 443, host, signal }))).toEqual(expected);
    expect(signals).toHaveLength(before);
  },
);

it.each([
  'write-buffer',
  'write-string',
  'write-view',
  'end-buffer',
  'end-string',
  'end-callback',
  'end',
])('empty %s during a GET adds no request', async (kind) => {
  async function run(s: net.Socket) {
    const callbacks: string[] = [];
    const chunks: Buffer[] = [];
    const closed = new Promise<void>((resolve, reject) => {
      s.on('data', (chunk) => chunks.push(chunk));
      s.on('error', reject);
      s.on('close', () => resolve());
    });
    const done = (e?: Error | null) => callbacks.push(e?.message ?? 'ok');
    s.write(get('/one'));
    if (kind.startsWith('write-')) {
      s.write(
        kind === 'write-string' ? '' : kind === 'write-view' ? new Uint8Array(0) : Buffer.alloc(0),
        done,
      );
      s.end();
    } else if (kind === 'end-callback') s.end(done);
    else if (kind === 'end') s.end();
    else s.end(kind === 'end-string' ? '' : Buffer.alloc(0), done);
    await closed;
    return [callbacks, Buffer.concat(chunks).toString().split('\r\n\r\n').slice(1)];
  }
  const expected = await run(net.connect(port, local));
  expect(expected[1]).toEqual(['/one']);
  const before = signals.length;
  expect(await run(registry(443, host))).toEqual(expected);
  expect(signals).toHaveLength(before + 1);
});

it('the mapped route leaves the Host of a request behind, in any case and twice, and all else as written', async () => {
  const headers = ['HOST', host, 'X-Twice', '1', 'host', host, 'x-twice', '2'];
  await new Promise<void>((resolve, reject) => {
    const request = https.get({ host, port: 443, path: '/mapped', headers }, (res) => {
      res.resume();
      resolve();
    });
    request.once('error', reject);
  });
  expect(handed).toEqual([
    ['X-Twice', '1'],
    ['x-twice', '2'],
    ['Connection', 'keep-alive'],
  ]);
});
