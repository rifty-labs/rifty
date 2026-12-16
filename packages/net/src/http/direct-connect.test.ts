import { afterEach, expect, it } from 'vitest';
import { bridgeCrossRealmPreview } from '../cross-realm/preview-port.ts';
import net from '../net.ts';
import { allocateEphemeralPort, registerPort, unregisterPort } from '../registry.ts';
import type { ClientSocket } from './client-socket.ts';
import http from './index.ts';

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

it('only the live creation can use its copied options, and the assigned connection cannot change servers', async () => {
  listen('original');
  let saved: unknown;
  const agent = new http.Agent();
  agent.createConnection = (o) => {
    saved = o;
    const socket: ClientSocket = net.connect(o);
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
  expect(() => net.connect(saved)).toThrow(/net.connect/);
  expect(() => net.connect(target)).toThrow(/net.connect/);
});

it('a preview bridge cannot prove a same-realm connection', async () => {
  const bridge = bridgeCrossRealmPreview(port, { timeoutMs: 50 });
  registerPort(port, bridge);
  const agent = new http.Agent();
  agent.createConnection = (o) => net.connect(o);
  try {
    await expect(request(agent)).rejects.toMatchObject({ feature: 'net.connect' });
    expect(agent.totalSocketCount).toBe(0);
  } finally {
    bridge.dispose();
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
    const socket = net.connect(o);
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
    [{ port: port + 1 }, 'http.Agent.port'],
    [{ host: 'localhost' }, 'http.Agent.host'],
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
  await expect(request(agent, 'example.invalid')).rejects.toMatchObject({ feature: 'net.connect' });
  unregisterPort(port);
  await expect(request(agent)).rejects.toMatchObject({ feature: 'net.connect' });
  expect(hits).toEqual([]);
});

it('delegation expires the original options and consults the connecting agent’s proxy', async () => {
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
  expect(() => net.connect(saved)).toThrow(/net.connect/);
  expect(hits).toEqual([]);
  expect(inner.totalSocketCount).toBe(0);
});

it('never interprets socket bytes as a request or opens a second exchange', async () => {
  listen('unexpected');
  const agent = new http.Agent();
  agent.createConnection = (o) => {
    const s = net.connect(o);
    expect(() => net.connect(o)).toThrow(/createConnection|net.connect/);
    s.write('CONNECT');
    return s;
  };
  await expect(request(agent)).rejects.toMatchObject({ feature: 'net.Socket.write' });
  expect(hits).toEqual([]);
});

it('refuses swapped sockets before either enters the agent books', async () => {
  listen('unexpected');
  const agent = new http.Agent({ keepAlive: true });
  const pending: (() => void)[] = [];
  const sockets: ClientSocket[] = [];
  agent.createConnection = (o, done) => {
    const slot = sockets.length;
    sockets.push(net.connect(o));
    pending.push(() => (done as (err: null, socket: unknown) => void)(null, sockets[1 - slot]));
    return undefined;
  };
  const pair = [request(agent), request(agent)];
  for (const assign of pending) assign();
  expect(await Promise.all(pair)).toEqual([
    expect.objectContaining({ feature: 'http.ClientRequest.onSocket' }),
    expect.objectContaining({ feature: 'http.ClientRequest.onSocket' }),
  ]);
  expect(agent.totalSocketCount).toBe(0);
  expect(sockets.every((s) => s.destroyed)).toBe(true);
  expect(hits).toEqual([]);
});

it('rejects a foreign socket returned asynchronously after a direct connect', async () => {
  listen('unexpected');
  const agent = new http.Agent();
  const opened: ClientSocket[] = [];
  agent.createConnection = (o, done) => {
    opened.push(net.connect(o));
    queueMicrotask(() => {
      (done as (err: null, socket: unknown) => void)(null, new net.Socket({ writable: false }));
    });
    return undefined;
  };
  expect(await request(agent)).toMatchObject({ feature: 'http.ClientRequest.onSocket' });
  expect(opened[0]?.destroyed).toBe(true);
  expect(agent.totalSocketCount).toBe(0);
  expect(hits).toEqual([]);
});

it('cleans up an abandoned connection on construction failure before its first event', async () => {
  listen('unexpected');
  const agent = new http.Agent();
  const opened: ClientSocket[] = [];
  agent.createConnection = (o) => {
    opened.push(net.connect(o));
    throw Error('stop');
  };
  await expect(request(agent)).rejects.toThrow('stop');
  expect(opened[0]?.destroyed).toBe(true);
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

it('passing live options to a different request cannot mint the original socket', async () => {
  listen('own');
  let refusal: unknown;
  class A extends http.Agent {
    override createSocket(...args: Parameters<typeof http.Agent.prototype.createSocket>) {
      const [req, o] = args;
      if (!('onSocket' in req)) return void net.connect(o);
      try {
        Reflect.apply(this.createSocket, this, [{ getHeader() {} }, o, () => {}]);
      } catch (e) {
        refusal = e;
      }
      super.createSocket(...args);
    }
  }
  const agent = new A();
  agent.createConnection = (o) => net.connect(o);
  expect(await request(agent)).toBeUndefined();
  expect(refusal).toMatchObject({ feature: 'net.connect' });
  expect(hits).toEqual(['own']);
});

it('a custom completion cannot assign a foreign socket or abandon its own', async () => {
  listen('unexpected');
  const agent = new http.Agent();
  const foreign = new net.Socket({ writable: false });
  const opened: ClientSocket[] = [];
  agent.createSocket = (_req, o, cb) => {
    opened.push(net.connect(o));
    Reflect.apply(cb, undefined, [null, foreign]);
  };
  expect(await request(agent)).toMatchObject({ feature: 'http.ClientRequest.onSocket' });
  expect(opened[0]?.destroyed).toBe(true);
  expect(foreign.destroyed).toBe(false);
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
  const bridge = bridgeCrossRealmPreview(port, { timeoutMs: 50 });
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
    const socket = net.connect(o);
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
    const refusal = expect.objectContaining({ feature: 'net.connect' });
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

it('an error completion does not destroy another request’s direct socket', async () => {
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
  expect(await Promise.all([request(agent), request(agent)])).toEqual([undefined, fault]);
  expect(hits).toEqual(['first']);
  expect(agent.totalSocketCount).toBe(0);
});

it.each(['same', 'other'])(
  'a retry on the %s origin can take the slot before a deferred drain',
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
      expect(hits).toEqual(['/first', '/retry', '/queued']);
      expect(observed).toEqual([1, 1, 1]);
      expect(agent.totalSocketCount).toBe(0);
      expect(Object.keys(agent.requests)).toEqual([]);
    } finally {
      unregisterPort(other);
      agent.destroy();
    }
  },
);

it('queued delegation expires the key and delivers the error before assignment', async () => {
  registerPort(port, () => {
    hits.push('local');
    return new Response('ok', { headers: { Connection: 'close' } });
  });
  const inner = new http.Agent({ maxSockets: 1 });
  const released: Promise<void>[] = [];
  inner.createConnection = (o) => {
    const socket = net.connect(o);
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
  expect(() => net.connect(saved)).toThrow(/net.connect/);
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
