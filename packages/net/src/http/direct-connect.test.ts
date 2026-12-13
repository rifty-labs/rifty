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
