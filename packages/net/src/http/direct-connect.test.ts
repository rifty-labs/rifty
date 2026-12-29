import { getEventListeners } from 'node:events';
import { Duplex, NODE_NETWORK_FETCH, realmRecord } from '@riftydev/io';
import { afterEach, expect, it, vi } from 'vitest';
import { serveSiblingRealms } from '../cross-realm/loopback.ts';
import { bridgeCrossRealmPreview } from '../cross-realm/preview-port.ts';
import net from '../net.ts';
import { allocateEphemeralPort, registerPort, unregisterPort } from '../registry.ts';
import { ClientRequest } from './client-request.ts';
import { ClientSocket } from './client-socket.ts';
import http from './index.ts';

function localConnect(options: unknown) {
  const socket = net.connect(options);
  if (!(socket instanceof ClientSocket)) throw Error('expected a local HTTP socket');
  return socket;
}

// `net` alone has no `http-parser.wasm` (runtime-js reads it): a request over a program's own socket
// ends with `http.HTTPParser` here. With it: parity `http/own-socket*`.
const hits: string[] = [];
const port = allocateEphemeralPort();
const target = { host: '127.0.0.1', port };
function listen(body: string) {
  registerPort(port, () => {
    hits.push(body);
    return new Response(body);
  });
}
afterEach(() => {
  unregisterPort(port);
  hits.length = 0;
});

function request(agent: InstanceType<typeof http.Agent>, host = target.host) {
  return new Promise<unknown>((resolve) => {
    const req = http.get({ host, port, agent }, (res) => res.resume());
    let error: unknown;
    req.on('error', (e) => {
      error = e;
    });
    req.on('close', () => resolve(error));
  });
}

// Node 24.16.0 opens a new socket for copied options, including after delegation.
async function independent(options: unknown) {
  const s = net.connect(options);
  await new Promise<void>((resolve) => s.once('connect', () => resolve()));
  expect(s.destroyed).toBe(false);
  s.destroy();
}

// Node 24.16.0 leaves a socket the custom agent never returned open, even after a throw.
async function releaseUnused(socket: ClientSocket) {
  expect(socket.destroyed).toBe(false);
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  socket.destroy();
  await closed;
  expect(socket.destroyed).toBe(true);
  expect(hits).toEqual([]);
  unregisterPort(port);
  listen('rebound');
  await independent(target);
  expect(hits).toEqual([]);
}

it('a fresh connection can use copied options, the assigned connection cannot change servers', async () => {
  listen('original');
  let saved: unknown;
  const agent = new http.Agent();
  agent.createConnection = (o) => {
    saved = o;
    const socket: ClientSocket = localConnect(o);
    expect(socket.connecting).toBe(true);
    socket.once('connect', () => {
      expect(socket.connecting).toBe(false);
      unregisterPort(port);
      listen('new');
    });
    return socket;
  };
  expect(await request(agent)).toMatchObject({ code: 'ECONNRESET' });
  expect(hits).toEqual([]);
  expect(agent.totalSocketCount).toBe(0);
  await independent(saved);
  await independent(target);
  expect(hits).toEqual([]);
});

it('a port behind the preview bridge is no server of this realm: its request goes to the bridge', async () => {
  const leave = serveSiblingRealms(port, async () => {
    hits.push('behind the bridge');
    return new Response('');
  });
  const bridge = bridgeCrossRealmPreview(port);
  registerPort(port, bridge);
  const agent = new http.Agent();
  agent.createConnection = (o) => net.connect(o);
  try {
    expect(await request(agent)).toBeUndefined();
    expect(hits).toEqual(['behind the bridge']);
    expect(agent.totalSocketCount).toBe(0);
  } finally {
    bridge.dispose();
    leave();
  }
});

it('changing the registration loses the connection even if the handler is reused', async () => {
  const handler = () => {
    hits.push('replacement');
    return new Response('replacement');
  };
  registerPort(port, handler, Symbol());
  const agent = new http.Agent();
  agent.createConnection = (o) => {
    const socket = localConnect(o);
    socket.once('connect', () => {
      unregisterPort(port);
      registerPort(port, handler, Symbol());
    });
    return socket;
  };
  expect(await request(agent)).toMatchObject({ code: 'ECONNRESET' });
  expect(hits).toEqual([]);
  expect(agent.totalSocketCount).toBe(0);
});

it('classifies the actual socket options, with no fallback to another route or raw socket', async () => {
  listen('local');
  for (const [options, feature] of [
    [{ localAddress: '127.0.0.1' }, 'http.Agent.localAddress'],
    [{ proxyEnv: { HTTP_PROXY: 'http://127.0.0.1:6039' } }, 'http.Agent.proxyEnv'],
    [
      {
        lookup() {
          throw Error('must refuse before lookup');
        },
      },
      'http.Agent.lookup',
    ],
  ] as const) {
    const agent = new http.Agent(options);
    agent.createConnection = (o) => net.connect(o);
    await expect(
      request(agent, 'lookup' in options ? 'localhost' : target.host),
    ).rejects.toMatchObject({ feature });
  }
  const agent = new http.Agent();
  agent.createConnection = (o) => net.connect(o);
  // The agent now reaches DNS. Node 24 reports this reserved name on the request.
  expect(await request(agent, 'example.invalid')).toMatchObject({
    code: 'ENOTFOUND',
    syscall: 'getaddrinfo',
  });
  // Node connects to the port the agent names, and to nobody's as the kernel does.
  const elsewhere = new http.Agent({ port: port + 1 });
  elsewhere.createConnection = (o) => net.connect(o);
  expect(await request(elsewhere)).toMatchObject({ code: 'ECONNREFUSED', port: port + 1 });
  unregisterPort(port);
  expect(await request(agent)).toMatchObject({ code: 'ECONNREFUSED', port });
  expect(hits).toEqual([]);
  listen('localhost');
  const local = new http.Agent({ host: 'localhost' });
  local.createConnection = (o) => net.connect(o);
  expect(await request(local)).toBeUndefined();
  expect(hits).toEqual(['localhost']);
});

it('delegation leaves copied options independent and consults the connecting agent’s proxy', async () => {
  listen('unexpected');
  const outer = new http.Agent();
  const inner = new http.Agent({ proxyEnv: { HTTP_PROXY: 'http://127.0.0.1:6039' } });
  let saved: unknown;
  outer.createSocket = (req, options) => {
    saved = Object.freeze({ ...options });
    inner.addRequest(req, options);
  };
  inner.createConnection = (o) => net.connect(o);
  await expect(request(outer)).rejects.toMatchObject({ feature: 'http.Agent.proxyEnv' });
  await independent(saved);
  expect(hits).toEqual([]);
  expect(inner.totalSocketCount).toBe(0);
});

it('two connections are independent; one that carried bytes of its own needs the parser file', async () => {
  listen('unexpected');
  const refused: unknown[] = [];
  const agent = new http.Agent();
  agent.createConnection = (o) => {
    const s = localConnect(o);
    const other = net.connect(o);
    expect(other).not.toBe(s);
    for (const socket of [s, other]) socket.on('error', (err) => refused.push(err));
    other.end('CONNECT');
    s.write('CONNECT');
    return s;
  };
  expect(await request(agent)).toMatchObject({ feature: 'http.HTTPParser' });
  await vi.waitFor(() => expect(refused).toHaveLength(1));
  expect(refused).toMatchObject([{ feature: 'net.Socket.write.incomplete' }]);
  expect(hits).toEqual([]);
});

it('two fresh sockets can be assigned in reverse without swapping requests', async () => {
  registerPort(port, (req) => {
    const path = new URL(req.url).pathname;
    hits.push(path);
    return new Response(path, { headers: { Connection: 'close' } });
  });
  const agent = new http.Agent({ keepAlive: true });
  const pending: (() => void)[] = [];
  const sockets: ClientSocket[] = [];
  agent.createConnection = (o, done) => {
    const slot = sockets.length;
    sockets.push(localConnect(o));
    pending.push(() => (done as (err: null, socket: unknown) => void)(null, sockets[1 - slot]));
    return undefined;
  };
  // Node 24.16.0 sends each path on whichever unused socket the agent returns.
  const pair = ['/first', '/second'].map(
    (path) =>
      new Promise<string>((resolve, reject) => {
        let body = '';
        const req = http.get({ ...target, agent, path }, (res) => {
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            body += String(chunk);
          });
        });
        req.on('error', reject);
        req.once('close', () => resolve(body));
      }),
  );
  for (const assign of pending) assign();
  expect(await Promise.all(pair)).toEqual(['/first', '/second']);
  expect(agent.totalSocketCount).toBe(0);
  expect(sockets.every((s) => s.destroyed)).toBe(true);
  expect(hits.sort()).toEqual(['/first', '/second']);
});

it('a foreign socket needs the parser file, returned asynchronously after a direct connect', async () => {
  listen('unexpected');
  const agent = new http.Agent();
  const opened: ClientSocket[] = [];
  agent.createConnection = (o, done) => {
    opened.push(localConnect(o));
    queueMicrotask(() => {
      (done as (err: null, socket: unknown) => void)(null, new net.Socket({ writable: false }));
    });
    return undefined;
  };
  expect(await request(agent)).toMatchObject({ feature: 'http.HTTPParser' });
  // Node 24.16.0 leaves the unreturned socket open for its creator.
  await releaseUnused(opened[0] as ClientSocket);
  expect(agent.totalSocketCount).toBe(0);
  expect(hits).toEqual([]);
});

it('a construction throw leaves the unreturned socket with its creator', async () => {
  listen('unexpected');
  const agent = new http.Agent();
  const opened: ClientSocket[] = [];
  agent.createConnection = (o) => {
    opened.push(localConnect(o));
    throw Error('stop');
  };
  await expect(request(agent)).rejects.toThrow('stop');
  expect(agent.totalSocketCount).toBe(0);
  // Node 24.16.0 leaves the unreturned socket open for its creator.
  await releaseUnused(opened[0] as ClientSocket);
  expect(hits).toEqual([]);
});

it('an unconnected non-writable Socket is already ended and refuses writes', async () => {
  const socket = new net.Socket({ writable: false });
  const events: unknown[] = [];
  const close = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  socket.once('error', (e) => events.push((e as Error & { code: string }).code));
  expect(socket).toMatchObject({
    connecting: false,
    writable: false,
    writableEnded: true,
    destroyed: false,
  });
  expect(socket.write('x')).toBe(false);
  await close;
  expect(events).toEqual(['ERR_STREAM_WRITE_AFTER_END']);
  expect(socket).toMatchObject({ destroyed: true });
});

it('direct delegation keeps the request and checks the agent actually connecting', async () => {
  listen('unexpected');
  class Inner extends http.Agent {
    override createSocket(...args: Parameters<typeof http.Agent.prototype.createSocket>) {
      super.createSocket(...args);
    }
    override createConnection(o: unknown) {
      return net.connect(o);
    }
  }
  const inner = new Inner({ proxyEnv: { HTTP_PROXY: 'http://127.0.0.1:6039' } });
  const outer = new http.Agent();
  outer.createSocket = (req, o, cb) => inner.createSocket(req, Object.freeze({ ...o }), cb);
  await expect(request(outer)).rejects.toMatchObject({ feature: 'http.Agent.proxyEnv' });
  expect(hits).toEqual([]);
});

it('passing options to a different caller opens an independent connection', async () => {
  listen('own');
  const extra: ClientSocket[] = [];
  class A extends http.Agent {
    override createSocket(...args: Parameters<typeof http.Agent.prototype.createSocket>) {
      const [req, o] = args;
      if (!('onSocket' in req)) return void extra.push(localConnect(o));
      Reflect.apply(this.createSocket, this, [{ getHeader() {} }, o, () => {}]);
      super.createSocket(...args);
    }
  }
  const agent = new A();
  agent.createConnection = (o) => net.connect(o);
  expect(await request(agent)).toBeUndefined();
  expect(extra).toHaveLength(1);
  expect(extra[0]?.destroyed).toBe(false);
  extra[0]?.destroy();
  expect(hits).toEqual(['own']);
});

it('a foreign socket of a synchronous createSocket callback needs the parser file', async () => {
  listen('unexpected');
  const agent = new http.Agent();
  const foreign = new net.Socket({ writable: false });
  const opened: ClientSocket[] = [];
  agent.createSocket = (_req, o, cb) => {
    opened.push(localConnect(o));
    Reflect.apply(cb, undefined, [null, foreign]);
  };
  expect(await request(agent)).toMatchObject({ feature: 'http.HTTPParser' });
  // Node 24.16.0 leaves the unreturned socket open for its creator.
  await releaseUnused(opened[0] as ClientSocket);
  expect(foreign.destroyed).toBe(true);
  expect(agent.totalSocketCount).toBe(0);
  expect(hits).toEqual([]);
});

it('a superseded or duplicate success cannot reassign the live socket', async () => {
  listen('inner');
  const outer = new http.Agent();
  const inner = new http.Agent();
  const base = inner.createSocket;
  inner.createConnection = (o) => net.connect(o);
  outer.createSocket = (req, o, late) => {
    inner.createSocket = (next, options, cb) => {
      base.call(inner, next, options, (err, socket) => {
        cb(err, socket);
        late(err, socket);
        cb(err, socket);
      });
    };
    inner.addRequest(req, o);
  };
  const events: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const req = http.get({ ...target, agent: outer }, (res) => {
      res.on('end', () => events.push('end'));
      res.resume();
    });
    req.on('socket', () => events.push('socket'));
    req.on('error', reject);
    req.on('close', () => resolve());
  });
  expect(events).toEqual(['socket', 'end']);
  expect(hits).toEqual(['inner']);
  expect(inner.totalSocketCount).toBe(0);
});

it('the base connection also withholds readiness for a preview bridge', async () => {
  const bridge = bridgeCrossRealmPreview(port);
  registerPort(port, bridge);
  const agent = new http.Agent();
  const base = agent.createConnection;
  const connected: boolean[] = [];
  agent.createConnection = (o) => {
    const socket = base.call(agent, o) as ClientSocket;
    socket.once('connect', () => connected.push(true));
    return socket;
  };
  try {
    expect(await request(agent)).toBeUndefined();
    expect(connected).toEqual([]);
  } finally {
    bridge.dispose();
  }
});

it('a pending cancellation owns the late connect error when its server closes', async () => {
  listen('unused');
  const agent = new http.Agent({ keepAlive: true });
  const events: unknown[] = [];
  let closed: Promise<void> | undefined;
  agent.createConnection = (o) => {
    const socket = localConnect(o);
    closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    return socket;
  };
  const req = http.get({ ...target, agent });
  req.on('error', (e) => events.push((e as { code: string }).code));
  req.on('close', () => events.push('close'));
  req.destroy();
  unregisterPort(port);
  await closed;
  expect(events).toEqual(['ECONNRESET', 'close']);
  expect(agent.totalSocketCount).toBe(0);
  expect(hits).toEqual([]);
});

it('queued local refusals return the released slot to the next origin', async () => {
  const agent = new http.Agent({ keepAlive: true, maxTotalSockets: 1 });
  agent.createConnection = (o) => net.connect(o);
  registerPort(port, () => {
    hits.push('first');
    unregisterPort(port);
    return new Response('ok', { headers: { Connection: 'close' } });
  });
  const other = allocateEphemeralPort();
  registerPort(other, () => {
    hits.push('last');
    return new Response('ok', { headers: { Connection: 'close' } });
  });
  try {
    const first = request(agent);
    const b = request(agent);
    const c = request(agent);
    const last = new Promise<void>((resolve, reject) => {
      const req = http.get({ ...target, port: other, agent }, (res) => res.resume());
      req.on('error', reject);
      req.on('close', () => resolve());
    });
    const refusal = expect.objectContaining({ code: 'ECONNREFUSED' });
    expect(await Promise.all([first, b, c, last])).toEqual([
      undefined,
      refusal,
      refusal,
      undefined,
    ]);
    expect(hits).toEqual(['first', 'last']);
    expect(agent.totalSocketCount).toBe(0);
    expect(Object.keys(agent.requests)).toEqual([]);
  } finally {
    unregisterPort(other);
    agent.destroy();
  }
});

it('a handed-over socket reports the error to its assigned request only', async () => {
  listen('first');
  const agent = new http.Agent({ keepAlive: true });
  const base = agent.createSocket;
  let first: Parameters<Parameters<typeof base>[2]>[1];
  const fault = Error('second');
  agent.createConnection = (o) => net.connect(o);
  agent.createSocket = (req, o, cb) => {
    if (first) return cb(fault, first);
    base.call(agent, req, o, (err, socket) => {
      first = socket;
      cb(err, socket);
    });
  };
  // Node 24.16.0 destroys the supplied socket. Its _hadError suppresses the second error.
  expect(await Promise.all([request(agent), request(agent)])).toEqual([fault, undefined]);
  expect(hits).toEqual([]);
  expect(agent.totalSocketCount).toBe(0);
});

it.each(['same', 'other'])(
  'a retry on the %s origin takes the slot behind the request that waits, as in Node',
  async (origin) => {
    const agent = new http.Agent(origin === 'same' ? { maxSockets: 1 } : { maxTotalSockets: 1 });
    agent.createConnection = (o) => net.connect(o);
    const observed: number[] = [];
    const live = (req: Request) => {
      hits.push(new URL(req.url).pathname);
      observed.push(agent.totalSocketCount);
      return new Response('ok', { headers: { Connection: 'close' } });
    };
    registerPort(port, (req) => {
      unregisterPort(port);
      return live(req);
    });
    const other = allocateEphemeralPort();
    let retry: Promise<void> | undefined;
    function send(path: string, dest = port) {
      return new Promise<void>((resolve, reject) => {
        const req = http.get({ ...target, port: dest, path, agent }, (res) => res.resume());
        req.on('error', (err) => {
          if (path !== '/refused') return reject(err);
          registerPort(port, live);
          registerPort(other, live);
          retry = send('/retry', origin === 'same' ? port : other);
        });
        req.on('close', () => resolve());
      });
    }
    try {
      await Promise.all([send('/first'), send('/refused'), send('/queued')]);
      await retry;
      expect(hits).toEqual(['/first', '/queued', '/retry']);
      expect(observed).toEqual([1, 1, 1]);
      expect(agent.totalSocketCount).toBe(0);
      expect(Object.keys(agent.requests)).toEqual([]);
    } finally {
      unregisterPort(other);
      agent.destroy();
    }
  },
);

it('queued delegation delivers the error before assignment despite independent connects', async () => {
  registerPort(port, () => {
    hits.push('local');
    return new Response('ok', { headers: { Connection: 'close' } });
  });
  const inner = new http.Agent({ maxSockets: 1 });
  const released: Promise<void>[] = [];
  inner.createConnection = (o) => {
    const socket = localConnect(o);
    released.push(new Promise<void>((resolve) => socket.once('close', () => resolve())));
    return socket;
  };
  const outer = new http.Agent();
  const holder = request(inner);
  const fault = Error('late');
  let saved: unknown;
  outer.createSocket = (req, o, cb) => {
    saved = o;
    inner.addRequest(req, o);
    cb(fault);
  };
  const events: unknown[] = [];
  const next = new Promise<void>((resolve) => {
    const req = http.get({ ...target, agent: outer }, (res) => res.resume());
    let closes = 0;
    req.on('error', (err) => events.push(err));
    req.on('close', () => {
      events.push('close');
      if (++closes === 2) resolve();
    });
  });
  expect(Object.values(inner.requests).flat()).toHaveLength(1);
  await independent(saved);
  await Promise.all([holder, next]);
  expect(released).toHaveLength(2);
  await Promise.all(released);
  expect(events).toEqual([
    fault,
    'close',
    expect.objectContaining({ code: 'ECONNRESET' }),
    'close',
  ]);
  expect(hits).toEqual(['local']);
  expect(inner.totalSocketCount).toBe(0);
  expect(Object.keys(inner.requests)).toEqual([]);
});

it('bytes of another protocol destroy an unassigned connection by name', async () => {
  listen('unused');
  const socket = net.connect({ ...target, timeout: 5000 });
  const events: unknown[] = [];
  for (const name of ['connect', 'timeout', 'error', 'close'])
    socket.on(name, (arg) => events.push([name, (arg as { feature?: string })?.feature ?? arg]));
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  expect(socket.connecting).toBe(true);
  expect(socket.read()).toBeNull();
  socket.write('*1\r\n$4\r\nPING\r\n');
  await closed;
  expect(events).toEqual([
    ['connect', undefined],
    ['error', 'net.Socket.write'],
    ['close', true],
  ]);
  expect(hits).toEqual([]);
});

it('raw bracketed hosts refuse while an IPv6 URL supplies an unbracketed address', async () => {
  listen('url');
  expect(() => net.connect({ host: '[::1]', port })).toThrow(/net.connect/);
  const agent = new http.Agent();
  agent.createConnection = (o) => net.connect(o);
  await new Promise<void>((resolve, reject) => {
    const req = http.get(`http://[::1]:${port}/`, { agent }, (res) => res.resume());
    req.once('error', reject);
    req.once('close', () => resolve());
  });
  expect(hits).toEqual(['url']);
});

it('adopts the returned connection exactly once and follows its actual registration', async () => {
  listen('wrong');
  const other = allocateEphemeralPort();
  registerPort(other, () => {
    hits.push('connected');
    return new Response('ok', { headers: { Connection: 'close' } });
  });
  try {
    const socket = net.connect({ ...target, port: other });
    const agent = new http.Agent();
    agent.createConnection = () => socket;
    const first = request(agent);
    const second = request(agent);
    expect(await second).toMatchObject({ feature: 'http.ClientRequest.onSocket' });
    expect(await first).toBeUndefined();
    expect(hits).toEqual(['connected']);
    expect(agent.totalSocketCount).toBe(0);
  } finally {
    unregisterPort(other);
  }
});

it('a queued foreign completion fails its request, its closed socket serves the waiter', async () => {
  registerPort(port, (req) => {
    hits.push(new URL(req.url).pathname);
    return new Response('ok', { headers: { Connection: 'close' } });
  });
  const agent = new http.Agent({ maxSockets: 1 });
  let count = 0;
  agent.createConnection = (options, done) => {
    if (++count !== 2) return net.connect(options);
    queueMicrotask(() =>
      Reflect.apply(done as () => void, undefined, [null, new net.Socket({ writable: false })]),
    );
    return undefined;
  };
  function send(path: string) {
    return new Promise<unknown>((resolve) => {
      const req = http.get({ ...target, agent, path }, (res) => res.resume());
      let error: unknown;
      req.on('error', (err) => {
        error = err;
      });
      req.once('close', () => resolve(error));
    });
  }
  const holder = send('/holder');
  const refused = send('/refused');
  const waiter = send('/waiter');
  expect(await holder).toBeUndefined();
  expect(await refused).toMatchObject({ feature: 'http.HTTPParser' });
  expect(await waiter).toBeUndefined();
  expect(hits).toEqual(['/holder', '/waiter']);
  expect(agent.totalSocketCount).toBe(0);
  expect(agent.requests).toEqual({});
});

it('a queued direct option refusal releases its slot to the next request', async () => {
  registerPort(port, (req) => {
    hits.push(new URL(req.url).pathname);
    return new Response('ok', { headers: { Connection: 'close' } });
  });
  const agent = new http.Agent({ maxSockets: 1 });
  let count = 0;
  agent.createConnection = (options) =>
    net.connect(++count === 2 ? { ...(options as object), localAddress: '127.0.0.1' } : options);
  const first = request(agent);
  const refused = request(agent);
  const last = request(agent);
  expect(await first).toBeUndefined();
  expect(await refused).toMatchObject({ feature: 'http.Agent.localAddress' });
  expect(await last).toBeUndefined();
  expect(hits).toEqual(['/', '/']);
  expect(agent.totalSocketCount).toBe(0);
  expect(agent.requests).toEqual({});
});

it.each(['inherited', 'hidden'])('classifies %s direct connect options', (kind) => {
  listen('unused');
  function options(key: string, value: unknown) {
    const o =
      kind === 'inherited'
        ? Object.create({ [key]: value })
        : Object.defineProperty({}, key, { value });
    return Object.freeze(Object.assign(o, { ...target, host: 'localhost' }));
  }
  expect(() =>
    net.connect(
      options('lookup', () => {
        throw Error('unexpected lookup');
      }),
    ),
  ).toThrow('unexpected lookup');
  expect(() => net.connect(options('localAddress', 'bad'))).toThrow(
    expect.objectContaining({ code: 'ERR_INVALID_IP_ADDRESS' }),
  );
  expect(() => net.connect(options('noDelay', false))).toThrow(/net.connect.noDelay/);
  expect(hits).toEqual([]);
});

it('a lookup that names another machine is refused by name', async () => {
  const lookup = (_host: string, _options: object, done: (...answer: unknown[]) => void) =>
    done(null, [{ address: '10.0.0.1', family: 4 }]);
  const socket = net.connect({ port, lookup });
  expect(await new Promise((ok) => socket.on('error', ok))).toMatchObject({
    feature: 'net.connect.lookup',
    message: expect.stringContaining('localhost is 10.0.0.1, not the project'),
  });
});

it('a socket whose lookup throws leaves nothing at its process', () => {
  const { signal } = new AbortController();
  let held = 0;
  const loop = { ref: () => held++, unref: () => held--, processEnd: signal };
  Object.assign(realmRecord, { [NODE_NETWORK_FETCH]: { loop } });
  const left = () => [held, getEventListeners(signal, 'abort').length];
  const lookup = () => {
    throw Error('mine');
  };
  expect(() => net.connect({ port, lookup })).toThrow('mine');
  expect(left()).toEqual([0, 0]);
  const socket = net.connect(target);
  expect(left()).toEqual([1, 1]);
  socket.destroy();
  expect(left()).toEqual([0, 0]);
  Reflect.deleteProperty(realmRecord, NODE_NETWORK_FETCH);
});

it('an error handed over with a socket returns its slot to the queue', async () => {
  listen('next');
  const agent = new http.Agent({ maxSockets: 1 });
  const fault = Error('veto');
  const base = agent.createSocket;
  const opened: ClientSocket[] = [];
  const closed: Promise<void>[] = [];
  agent.createConnection = (o) => {
    const s = localConnect(o);
    opened.push(s);
    closed.push(new Promise<void>((resolve) => s.once('close', () => resolve())));
    return s;
  };
  agent.createSocket = (req, o, cb) =>
    base.call(agent, req, o, (err, s) => cb(opened.length === 1 ? fault : err, s));
  expect(await Promise.all([request(agent), request(agent)])).toEqual([fault, undefined]);
  // A successful request can close before the socket leaves the agent's books.
  await Promise.all(closed);
  expect(opened[0]?.destroyed).toBe(true);
  expect(hits).toEqual(['next']);
  expect(agent.totalSocketCount).toBe(0);
  expect(agent.requests).toEqual({});
});

it('an error handed over with an already closed socket still reaches the request', async () => {
  listen('unused');
  const agent = new http.Agent();
  const socket = net.connect(target);
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  socket.destroy();
  await closed;
  const fault = Error('veto');
  agent.createSocket = (_req, _o, cb) => Reflect.apply(cb, undefined, [fault, socket]);
  expect(await request(agent)).toBe(fault);
  expect(hits).toEqual([]);
});

it('an adopted socket stays with its request after a refused operation', async () => {
  listen('adopted');
  const agent = new http.Agent();
  const ready: boolean[] = [];
  agent.createConnection = (o) => {
    const socket = localConnect(o);
    socket.once('connect', () => {
      expect(() => socket.read()).toThrow(/net.Socket.read/);
      expect(() => socket.write('raw')).toThrow(/net.Socket.write/);
      expect(() => socket.end()).toThrow(/net.Socket.end/);
      expect(socket.setKeepAlive(false).setNoDelay(false)).toBe(socket);
      ready.push(!socket.destroyed);
    });
    return socket;
  };
  expect(await request(agent)).toBeUndefined();
  expect(ready).toEqual([true]);
  expect(hits).toEqual(['adopted']);
});

it('local TCP setters return the socket and coerce only the keep-alive delay', async () => {
  listen('unused');
  const socket = net.connect(target);
  try {
    for (const enable of [undefined, false, true, 0, 'yes', Symbol()]) {
      expect(socket.setNoDelay(enable)).toBe(socket);
      expect(socket.setKeepAlive(enable)).toBe(socket);
    }
    let reads = 0;
    expect(
      socket.setKeepAlive(false, {
        valueOf() {
          reads++;
          return 1000;
        },
      }),
    ).toBe(socket);
    expect(reads).toBe(1);
    expect(() => socket.setKeepAlive(true, Symbol())).toThrow(TypeError);
    expect(() => socket.setKeepAlive(false, 1n)).toThrow(TypeError);
    const fault = Error('delay');
    expect(() =>
      socket.setKeepAlive(true, {
        valueOf() {
          throw fault;
        },
      }),
    ).toThrow(fault);
    await new Promise<void>((resolve) => socket.once('ready', () => resolve()));
    expect(socket.setNoDelay(false).setKeepAlive(false)).toBe(socket);
  } finally {
    socket.destroy();
  }
});

it('late createConnection callback after an immediate guest throw', async () => {
  listen('unused');
  const agent = new http.Agent();
  const base = agent.createSocket;
  const events: unknown[] = [];
  const guest = Error('guest');
  const late = Error('late');
  agent.createSocket = (req, options, done) => {
    if (req instanceof ClientRequest) {
      req.on('error', (err) => events.push(err));
      req.on('close', () => events.push('close'));
    }
    base.call(agent, req, options, done);
  };
  const callback = new Promise<void>((resolve) => {
    agent.createConnection = (options, done) => {
      const socket = localConnect(options);
      socket.once('close', () => {
        (done as (err: Error) => void)(late);
        resolve();
      });
      socket.destroy();
      throw guest;
    };
  });
  expect(() => http.request({ ...target, agent })).toThrow(guest);
  await callback;
  await new Promise<void>((resolve) => setImmediate(resolve));
  // Node 24.16.0 still delivers the callback after a guest's own throw.
  expect(events).toEqual([late, 'close']);
  expect(hits).toEqual([]);
  expect(agent.totalSocketCount).toBe(0);
});

it.each(['setKeepAlive', 'setNoDelay', 'write'] as const)(
  'a queued %s leaves the third GET serviceable at maxSockets 1',
  async (member) => {
    registerPort(port, (req) => {
      hits.push(new URL(req.url).pathname);
      return new Response('ok', { headers: { Connection: 'close' } });
    });
    const agent = new http.Agent({ maxSockets: 1 });
    let calls = 0;
    agent.createConnection = (options) => {
      const s = net.connect(options);
      if (++calls === 2) {
        if (member === 'write') s.write('raw');
        else s[member](false);
      }
      return s;
    };
    const paths = ['/first', '/second', '/third'];
    const results = await Promise.all(
      paths.map(
        (path) =>
          new Promise<unknown[]>((resolve) => {
            const events: unknown[] = [];
            const req = http.get({ ...target, path, agent }, (r) => {
              events.push(r.statusCode);
              r.resume();
            });
            req.on('error', (e) => events.push(e));
            req.on('close', () => {
              events.push('close');
              resolve(events);
            });
          }),
      ),
    );
    const raw = member === 'write';
    expect(results).toEqual([
      [200, 'close'],
      [raw ? expect.objectContaining({ feature: 'http.HTTPParser' }) : 200, 'close'],
      [200, 'close'],
    ]);
    expect(hits).toEqual(raw ? ['/first', '/third'] : paths);
    expect(agent.totalSocketCount).toBe(0);
    expect(agent.requests).toEqual({});
  },
);

it('a stream wrapped around the exchange of this request is refused on the request', async () => {
  listen('unexpected');
  const agent = new http.Agent();
  agent.createConnection = function (...args) {
    const base = http.Agent.prototype.createConnection.apply(this, args) as ClientSocket;
    const write = (chunk: unknown, _: unknown, done: () => void) => void base.write(chunk, done);
    return new Duplex({ read() {}, write });
  };
  expect(await request(agent, 'far.test')).toMatchObject({
    feature: 'http.ClientRequest.onSocket',
  });
  expect(hits).toEqual([]);
});

// Whose socket it will be is known when it comes: Node does all three over any of them.
it.each([
  ['setNoDelay', (req: ClientRequest) => req.setNoDelay(false)],
  ['setSocketKeepAlive', (req: ClientRequest) => req.setSocketKeepAlive(false)],
  ['addTrailers', (req: ClientRequest) => req.addTrailers({ T: 'v' })],
])(
  '%s that fetch cannot do: thrown with its exchange there, its error before',
  async (name, ask) => {
    listen('first');
    const agent = new http.Agent({ maxSockets: 1 });
    const refusal = { feature: `http.ClientRequest.${name}` };
    const open = () => http.get({ ...target, agent }, (res) => res.resume());
    const [first, queued] = [open(), open()];
    expect(() => ask(first)).toThrow(expect.objectContaining(refusal));
    ask(queued);
    const error = new Promise((resolve) => queued.on('error', resolve));
    expect(await error).toMatchObject(refusal);
    await vi.waitFor(() => expect(agent.totalSocketCount).toBe(0));
    expect(hits).toEqual(['first']);
  },
);
