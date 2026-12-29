/**
 * Tests for `HttpServer.listen` overloads.
 *
 * F05-T1 (Q-2026-05-30-101): Node's real `http.Server.listen` accepts an
 * options object — `server.listen({ port, host }, cb)` — in addition to the
 * bare-number form. `@effect/platform-node`'s `NodeHttpServer.layer` drives
 * `listen` exclusively through the options-object overload. Before this fix,
 * the options object was assigned verbatim as `this.port` and handed to
 * `registerPort`, so the port registry keyed on a non-number: the port was
 * unroutable (502) while `'listening'` still fired (the silent-bind trap).
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { NotImplementedError } from '@riftydev/io';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openProgramNet } from '../builtins.ts';
import { PreviewCookies } from '../cross-realm/preview-cookies.ts';
import { passSockets } from '../cross-realm/preview-socket-cookies.ts';
import net, { HttpFramedSocket } from '../net.ts';
import { dispatchToPort, listPorts, unregisterPort } from '../registry.ts';
import { BridgedWebSocket } from '../ws/bridge.ts';
import { channelNameFor, portChannelNameForPort } from '../ws/channel.ts';
import httpDefault from './index.ts';
import type { ServerResponse } from './node-messages.ts';
import type { IncomingMessageFromFetch } from './request.ts';
import type { ServerSocket } from './server-socket.ts';
import { createServer } from './server.ts';
import './upgrade-file.fixture.ts';

const requireFromHere = createRequire(import.meta.url);

interface RealWsConnection {
  on(event: 'message', cb: (data: unknown) => void): void;
  on(event: 'close', cb: () => void): void;
  send(data: string): void;
  terminate(): void;
}

interface RealWsServer {
  on(
    event: 'connection',
    cb: (
      socket: RealWsConnection,
      request?: { readonly headers: Record<string, string | undefined> },
    ) => void,
  ): void;
  close(cb?: () => void): void;
}

type RealWsServerCtor = new (options: {
  server: unknown;
  path?: string;
  handleProtocols?: (protocols: Set<string>) => string | false;
}) => RealWsServer;

afterEach(() => {
  vi.useRealTimers();
  for (const p of listPorts()) unregisterPort(p);
});

const listenZero = (s: ReturnType<typeof createServer>): Promise<void> =>
  new Promise<void>((resolve) => s.listen(0, () => resolve()));

const listenOn = (s: ReturnType<typeof createServer>, port: number): Promise<void> =>
  new Promise<void>((resolve) => s.listen({ port }, () => resolve()));

describe('http module static surface (backlog net/http-server-introspection)', () => {
  it('exposes http.METHODS as a sorted array including the common verbs', () => {
    expect(Array.isArray(httpDefault.METHODS)).toBe(true);
    expect(httpDefault.METHODS).toContain('GET');
    expect(httpDefault.METHODS).toContain('POST');
    expect(httpDefault.METHODS).toContain('DELETE');
    expect([...httpDefault.METHODS]).toEqual([...httpDefault.METHODS].sort());
  });

  it('exposes http.maxHeaderSize as the Node default (advisory, not enforced)', () => {
    expect(httpDefault.maxHeaderSize).toBe(16384);
  });
});

describe('HttpServer.listen(0) — virtual ephemeral ports (backlog net/listen-zero-ephemeral-ports)', () => {
  it('listen(0) allocates a virtual ephemeral port reachable via address().port', async () => {
    const s = createServer((_req, res) => res.end('zero'));
    await listenZero(s);
    const port = s.address()?.port as number;
    expect(port).toBeGreaterThanOrEqual(49152);
    expect(port).toBeLessThanOrEqual(65535);
    expect(listPorts()).toContain(port);
    const resp = await dispatchToPort(port, new Request(`http://preview.local:${port}/`));
    expect(await resp.text()).toBe('zero');
  });

  it('listen({ port: 0 }) also allocates a virtual ephemeral port', async () => {
    const s = createServer((_req, res) => res.end('obj-zero'));
    await new Promise<void>((resolve) => s.listen({ port: 0 }, () => resolve()));
    const port = s.address()?.port as number;
    expect(port).toBeGreaterThanOrEqual(49152);
    const resp = await dispatchToPort(port, new Request(`http://preview.local:${port}/`));
    expect(await resp.text()).toBe('obj-zero');
  });

  it('two concurrent listen(0) servers get distinct, independently routable ports', async () => {
    const a = createServer((_req, res) => res.end('A'));
    const b = createServer((_req, res) => res.end('B'));
    await listenZero(a);
    await listenZero(b);
    const pa = a.address()?.port as number;
    const pb = b.address()?.port as number;
    expect(pa).not.toBe(pb);
    expect(await (await dispatchToPort(pa, new Request(`http://x:${pa}/`))).text()).toBe('A');
    expect(await (await dispatchToPort(pb, new Request(`http://x:${pb}/`))).text()).toBe('B');
  });

  it('close() frees the ephemeral port; a relisten(0) succeeds', async () => {
    const s = createServer((_req, res) => res.end('x'));
    await listenZero(s);
    const first = s.address()?.port as number;
    await new Promise<void>((resolve) => s.close(() => resolve()));
    expect(listPorts()).not.toContain(first);
    expect(s.address()).toBeNull();

    const s2 = createServer((_req, res) => res.end('y'));
    await listenZero(s2);
    const second = s2.address()?.port as number;
    expect(second).toBeGreaterThanOrEqual(49152);
    expect(listPorts()).toContain(second);
  });
});

describe('HttpServer.listen — options-object overload (Q-2026-05-30-101)', () => {
  it('listen(options) registers the port and fires listening', async () => {
    const s = createServer();
    let listened = false;
    s.on('listening', () => {
      listened = true;
    });
    // The port registers synchronously (intra-realm fast-path is unchanged); the
    // callback/`'listening'` are gated on the cross-realm bind-claim (ADR-0731),
    // so await the callback rather than a fixed microtask count.
    await new Promise<void>((resolve) => s.listen({ port: 4097 }, () => resolve()));
    expect(listPorts()).toContain(4097);
    expect(listened).toBe(true);
    s.close();
  });

  it('listen(port) bare-number form is unchanged', async () => {
    const s = createServer();
    let listened = false;
    s.on('listening', () => {
      listened = true;
    });
    await new Promise<void>((resolve) => s.listen(4098, () => resolve()));
    expect(listPorts()).toContain(4098);
    expect(listened).toBe(true);
    s.close();
  });

  it('address() reflects the numeric port from the options form after listening', async () => {
    const s = createServer();
    await new Promise<void>((resolve) => s.listen({ port: 4099 }, () => resolve()));
    expect(s.address()).toEqual({
      address: '127.0.0.1',
      family: 'IPv4',
      port: 4099,
    });
    s.close();
  });

  // ADR-0157 review C3: a second listen on a bound port emits an async `'error'`
  // EADDRINUSE (Node-faithful — NOT a sync throw, the server is returned and
  // `'listening'` never fires) instead of silently overwriting the registry.
  it('second listen on a bound port emits an EADDRINUSE error, not a silent overwrite', async () => {
    const first = createServer();
    await new Promise<void>((resolve) => first.listen({ port: 4110 }, () => resolve()));

    const second = createServer();
    let secondListened = false;
    second.on('listening', () => {
      secondListened = true;
    });
    const error = await new Promise<Error & Record<string, unknown>>((resolve) => {
      second.on('error', (...args: unknown[]) =>
        resolve(args[0] as Error & Record<string, unknown>),
      );
      second.listen({ port: 4110 });
    });
    expect(error.code).toBe('EADDRINUSE');
    expect(error.syscall).toBe('listen');
    expect(error.port).toBe(4110);
    expect(secondListened).toBe(false);
    // The original handler still owns the port (not clobbered).
    expect(listPorts().filter((p) => p === 4110)).toEqual([4110]);
  });

  it('listen(port, host, backlog, cb) fires the callback (npm ws { port } 4-arg form)', async () => {
    const s = createServer();
    const fired = await Promise.race([
      new Promise<boolean>((resolve) => s.listen(4096, '127.0.0.1', 511, () => resolve(true))),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
    ]);
    expect(fired).toBe(true);
    s.close();
  });
});

describe('createServer — options plus request listener', () => {
  it('accepts createServer(options, requestListener) and dispatches the listener', async () => {
    const port = 4102;
    const s = createServer({}, (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    });
    await listenOn(s, port);

    const resp = await dispatchToPort(port, new Request(`http://preview.local:${port}/`));
    expect(resp.status).toBe(200);
    expect(resp.headers.get('content-type')).toBe('text/plain');
    expect(await resp.text()).toBe('ok');
    s.close();
  });

  it.each(['shouldUpgradeCallback', 'optimizeEmptyRequests'])(
    'throws by name for %s, whose effect is not delivered',
    (name) => {
      const value = name === 'optimizeEmptyRequests' ? true : () => true;
      expect(() => createServer({ [name]: value })).toThrow(
        new NotImplementedError(`http.createServer.options.${name}`),
      );
    },
  );

  it.each(['pauseOnConnect', 'blockList'])('net.createServer throws by name for %s', (name) => {
    expect(() => net.createServer({ [name]: true })).toThrow(`net.createServer.options.${name}`);
  });

  it('net.Socket throws by name for blockList', () => {
    expect(() => new net.Socket({ blockList: true } as never)).toThrow('net.Socket.blockList');
  });

  it.each([
    [{ path: '/tmp/s' }, 'path'],
    ['/tmp/s', 'path'],
    [{ fd: 3 }, 'fd'],
  ])('listen(%j) throws by name', (target, name) => {
    expect(() => createServer().listen(target as never)).toThrow(`net.Server.listen.${name}`);
  });

  it('refuses the connection a net.Server has of one request: it is no stream of bytes', () => {
    expect(() => createServer().emit('connection', new HttpFramedSocket())).toThrow(
      'http.Server.connection',
    );
  });
});

/**
 * F05-T2 (P3 first-light): the Effect-shaped consumption proof.
 *
 * `@effect/platform-node`'s `NodeHttpServer.layer` constructs the server with
 * NO handler (`createServer()` with zero args) and attaches its request
 * handler afterwards via `server.on('request', (req, res) => …)`. Spike B
 * confirmed this works AS-IS at the buffered level. This pins it as a
 * regression contract: over the now-routable port (F05-T1), a buffered
 * `res.writeHead(200, …) + res.end(jsonBody)` route dispatched through the
 * registry yields a 200 application/json Response with the exact body bytes —
 * proving the `emit('request')` path for the no-arg-constructor Effect form
 * with NONE of the streaming gaps (drain/pipe) in play.
 */
describe('HttpServer — raw bytes in the middle of a response', () => {
  const raw = 'HTTP/1.1 408 Request Timeout\r\n\r\n';

  it('break it at its client, as a parser does, and the connection closes', async () => {
    const server = createServer((_req, res) => {
      res.write('x');
      setTimeout(() => res.socket?.emit('error', new Error('broken')), 0);
    }).listen(0);
    server.on('clientError', (_err, socket) => (socket as ServerSocket).write(raw));
    const { port } = server.address() as { port: number };
    const response = await dispatchToPort(port, new Request(`http://localhost:${port}/`));
    await expect(response.text()).rejects.toMatchObject({ code: 'HPE_INVALID_CHUNK_SIZE' });
    await new Promise((resolve) => server.close(resolve));
  });
});

describe('HttpServer — no-handler createServer + on(request) buffered (P3 first-light)', () => {
  it('no-handler createServer + on(request) buffered end(body) dispatches 200 JSON', async () => {
    const port = 4100;
    // Effect form: no handler at construction; attach via .on('request').
    const s = createServer();
    // The `'request'` listener is typed by Node as `(req, res)`; rifty's
    // EventEmitter exposes the generic `(...args: unknown[])` shape, so narrow
    // the positional args to the documented event payload (no `any`).
    s.on('request', (...args: unknown[]) => {
      const res = args[1] as ServerResponse;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ version: 'x' }));
    });
    await listenOn(s, port);

    const resp = await dispatchToPort(port, new Request(`http://preview.local:${port}/version`));
    expect(resp.status).toBe(200);
    expect(resp.headers.get('content-type')).toBe('application/json');
    expect(await resp.text()).toBe(JSON.stringify({ version: 'x' }));
    s.close();
  });

  it('preserves explicitly flushed head through sync destroy while un-flushed writeHead+destroy resets', async () => {
    const port = 4101;
    const s = createServer((req, res) => {
      res.writeHead(200);
      if (req.url === '/flush') res.flushHeaders();
      res.destroy();
    });
    await listenOn(s, port);

    const flushed = await dispatchToPort(port, new Request(`http://localhost:${port}/flush`));
    expect(flushed.status).toBe(200);
    await expect(flushed.body!.getReader().read()).rejects.toMatchObject({ code: 'ECONNRESET' });

    await expect(
      dispatchToPort(port, new Request(`http://localhost:${port}/noflush`)),
    ).rejects.toMatchObject({ code: 'ECONNRESET' });
    s.close();
  });
});

describe('HttpServer — WebSocket upgrade bridge', () => {
  it('runs the real ws package in { server } mode over the bridge', async () => {
    const { WebSocketServer } = requireFromHere('ws') as {
      WebSocketServer: RealWsServerCtor;
    };
    const port = 4103;
    const httpServer = createServer();
    const requestArgs: unknown[][] = [];
    httpServer.on('request', (...args: unknown[]) => requestArgs.push(args));
    const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
    let serverBufferedAmount: number | undefined;
    wss.on('connection', (socket) => {
      // bufferedAmount reads `_socket._writableState.length`; a missing field
      // returns NaN. The bridge keeps no send queue, so it must read 0.
      serverBufferedAmount = (socket as unknown as { bufferedAmount: number }).bufferedAmount;
      socket.on('message', (data) => socket.send(`echo:${String(data)}`));
    });
    await listenOn(httpServer, port);

    const ws = new BridgedWebSocket(`ws://localhost:${port}/ws`, 'probe');
    const seen: string[] = [];
    ws.addEventListener('message', (event) => seen.push(String((event as MessageEvent).data)));
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('real ws bridge failed to open')), {
        once: true,
      });
    });
    ws.send('hello');
    await waitFor(() => seen.includes('echo:hello'));

    expect(requestArgs).toHaveLength(0);
    expect(serverBufferedAmount).toBe(0);
    ws.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    wss.close();
    httpServer.close();
  });

  it('accepts a remapped open frame whose URL keeps the page-origin port (ADR-0189)', async () => {
    // The preview bridge client keys the discovery channel by the GUEST port
    // (from the iframe's /preview/<port>/ prefix) but keeps the stock client's
    // URL — the browser-visible page origin, whose port is NOT the guest port.
    // Arriving on this server's own port channel IS the port intent; the URL
    // port must not be re-validated against it.
    const { WebSocketServer } = requireFromHere('ws') as {
      WebSocketServer: RealWsServerCtor;
    };
    const port = 4111; // NOT 4110 — the double-listen EADDRINUSE test above holds that claim
    const httpServer = createServer();
    const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
    let upgradeHost: string | undefined;
    let upgradeOrigin: string | undefined;
    wss.on('connection', (socket, request) => {
      upgradeHost = request?.headers.host;
      upgradeOrigin = request?.headers.origin;
      socket.send('remap-ok');
    });
    httpServer.listen({ port });
    // 'listening' is gated on the async cross-realm bind-claim (ADR-0731) —
    // the upgrade channel subscribes only after it; a microtask is not enough.
    await new Promise<void>((resolve) => httpServer.on('listening', () => resolve()));

    const stopHost = passSockets(port, new PreviewCookies());
    const channel = new BroadcastChannel(portChannelNameForPort(port));
    const seen: Array<{ type?: string; data?: unknown }> = [];
    channel.addEventListener('message', (e) => {
      seen.push((e as MessageEvent).data as { type?: string; data?: unknown });
    });
    channel.postMessage({
      type: 'open',
      cid: 'remap-cid-1',
      url: 'ws://localhost:5273/ws',
      protocols: [],
      headers: ['Origin', 'http://localhost:5273'],
    });
    await waitFor(() =>
      seen.some((frame) => frame.type === 'msg' && String(frame.data) === 'remap-ok'),
    );

    expect(seen.some((frame) => frame.type === 'open-ack')).toBe(true);
    expect(upgradeHost).toBe('localhost:5273');
    expect(upgradeOrigin).toBe('http://localhost:5273');
    channel.postMessage({
      type: 'close',
      cid: 'remap-cid-1',
      code: 1000,
      reason: '',
      from: 'client',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    channel.close();
    stopHost();
    wss.close();
    httpServer.close();
  });

  it('forwards an explicit local http.request Origin through the upgrade bridge', async () => {
    const { WebSocketServer } = requireFromHere('ws') as {
      WebSocketServer: RealWsServerCtor;
    };
    const port = 4119;
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/ws' });
    let upgradeOrigin: string | undefined;
    wss.on('connection', (_socket, request) => {
      upgradeOrigin = request?.headers.origin;
    });
    await listenOn(server, port);

    const socket = await new Promise<{ destroy(): void }>((resolve, reject) => {
      const request = httpDefault.request({
        hostname: 'localhost',
        port,
        path: '/ws',
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': 'AQIDBAUGBwgJCgsMDQ4PEA==',
          origin: 'null',
        },
      });
      request.on('upgrade', (_response: unknown, upgraded: unknown) =>
        resolve(upgraded as { destroy(): void }),
      );
      request.on('error', reject);
      request.end();
    });

    expect(upgradeOrigin).toBe('null');
    socket.destroy();
    wss.close();
    server.close();
  });

  it('takes a second `open` of one attempt for the first', async () => {
    const server = createServer();
    const asked: unknown[] = [];
    server.on('upgrade', (req, socket) => {
      asked.push((req as { headers: Record<string, unknown> }).headers['x-try']);
      (socket as { write(text: string): void }).write('HTTP/1.1 401 No\r\n\r\n');
    });
    await listenOn(server, 4122);
    const channel = new BroadcastChannel(portChannelNameForPort(4122));
    const seen: string[] = [];
    channel.addEventListener('message', (event) =>
      seen.push((event as MessageEvent<{ type: string }>).data.type),
    );
    for (const attempt of ['1', '2']) {
      const headers = ['X-Try', attempt];
      const open = { type: 'open', cid: 'twice', url: 'ws://localhost:4122/', headers };
      channel.postMessage({ ...open, passed: true });
    }
    channel.postMessage({ type: 'close', cid: 'twice', from: 'client', code: 1006 });
    channel.postMessage({ type: 'probe', cid: 'twice', passed: true });
    // The probe is answered last: after the client's `close` the attempt is nobody's.
    await waitFor(() => seen.includes('close'));
    expect(asked).toEqual(['1']);
    expect(seen).toEqual(['accept', 'reply', 'close']);
    channel.close();
    server.close();
    server.closeAllConnections();
  });

  it('gives a client one answer where two servers hear its port', async () => {
    const peer = new BroadcastChannel(portChannelNameForPort(4123));
    peer.addEventListener('message', (event) => {
      const { type, cid } = (event as MessageEvent<{ type: string; cid: string }>).data;
      if (type !== 'open') return;
      const answer = (text: string) =>
        peer.postMessage({ type: 'reply', cid, data: new TextEncoder().encode(text) });
      answer('HTTP/1.1 401 No\r\nContent-Length: 2\r\n\r\n');
      peer.postMessage({ type: 'open-ack', cid, protocol: '' });
      answer('no');
    });
    // Listens by the address, not by the port, as `BridgedWebSocketServer` does.
    const other = new BroadcastChannel(channelNameFor('ws://localhost:4123/chat'));
    const told: string[] = [];
    other.addEventListener('message', (event) =>
      told.push((event as MessageEvent<{ type: string }>).data.type),
    );
    const heard: string[] = [];
    await new Promise<void>((resolve) => {
      const request = httpDefault.get({
        port: 4123,
        path: '/chat',
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-key': 'AQIDBAUGBwgJCgsMDQ4PEA==',
        },
      });
      request.on('upgrade', () => heard.push('upgrade'));
      request.on('response', (response: unknown) => {
        const res = response as { on(event: string, listener: (data: unknown) => void): void };
        heard.push('response');
        res.on('data', (data) => heard.push(String(data)));
      });
      request.on('close', () => resolve());
    });
    expect(heard).toEqual(['response', 'no']);
    await waitFor(() => told.length > 1);
    expect(told).toEqual(['open', 'close']);
    other.close();
    peer.close();
  });

  it('propagates real ws terminate() to the bridged client', async () => {
    const { WebSocketServer } = requireFromHere('ws') as {
      WebSocketServer: RealWsServerCtor;
    };
    const port = 4105;
    const httpServer = createServer();
    const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
    wss.on('connection', (socket) => {
      socket.terminate();
    });
    await listenOn(httpServer, port);

    const ws = new BridgedWebSocket(`ws://localhost:${port}/ws`);
    const closeEvent = await new Promise<CloseEvent>((resolve, reject) => {
      ws.addEventListener('close', (event) => resolve(event as CloseEvent), { once: true });
      ws.addEventListener(
        'error',
        () => reject(new Error('terminate should close after upgrade')),
        {
          once: true,
        },
      );
    });

    expect(closeEvent.code).toBe(1006);
    expect(closeEvent.reason).toContain('socket destroyed');
    wss.close();
    httpServer.close();
  });

  it('counts an upgraded connection and lets a response refuse the upgrade (@fastify/websocket)', async () => {
    const server = createServer();
    const heads: unknown[] = [];
    let upgraded: { destroy(): void } | undefined;
    server.on('upgrade', (req, socket) => {
      upgraded = socket as { destroy(): void };
      const res = new httpDefault.ServerResponse(req as never);
      res.assignSocket(socket as never);
      server.getConnections((_error, count) => heads.push(count));
      res.on('finish', () => heads.push('finish', res.socket === (socket as unknown)));
      res.writeHead(404).end('no route');
    });
    await listenOn(server, 4118);
    const ws = new BridgedWebSocket('ws://localhost:4118/none');
    const { code } = await new Promise<CloseEvent>((resolve) =>
      ws.addEventListener('close', (event) => resolve(event as CloseEvent), { once: true }),
    );
    expect(code).toBe(1006);
    expect(heads).toEqual([1, 'finish', true]);
    // Node's count too: an upgraded socket is the program's, and it closed nothing.
    const connections = () =>
      new Promise((resolve) => server.getConnections((_error, count) => resolve(count)));
    expect(await connections()).toBe(1);
    upgraded?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await connections()).toBe(0);
  });

  it('lets the real ws server choose the accepted subprotocol', async () => {
    const { WebSocketServer } = requireFromHere('ws') as {
      WebSocketServer: RealWsServerCtor;
    };
    const port = 4106;
    const httpServer = createServer();
    const wss = new WebSocketServer({
      server: httpServer,
      path: '/ws',
      handleProtocols: (protocols) => (protocols.has('b') ? 'b' : false),
    });
    wss.on('connection', (socket) => {
      socket.send('ok');
    });
    await listenOn(httpServer, port);

    const ws = new BridgedWebSocket(`ws://localhost:${port}/ws`, ['a', 'b']);
    const seen: string[] = [];
    ws.addEventListener('message', (event) => seen.push(String((event as MessageEvent).data)));
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('subprotocol bridge failed to open')), {
        once: true,
      });
    });

    expect(ws.protocol).toBe('b');
    await waitFor(() => seen.includes('ok'));
    ws.close();
    wss.close();
    httpServer.close();
  });

  it('an ended program accepts no WebSocket; one it left open is told', async () => {
    const { WebSocketServer } = requireFromHere('ws') as { WebSocketServer: RealWsServerCtor };
    const port = 4121;
    const program = openProgramNet();
    const server = createServer();
    let accepted = 0;
    new WebSocketServer({ server, path: '/ws' }).on('connection', () => accepted++);
    await listenOn(server, port);
    const open = new BridgedWebSocket(`ws://localhost:${port}/ws`);
    await new Promise((up) => open.addEventListener('open', up, { once: true }));

    expect(program.end()).toBe(true);
    const late = new BridgedWebSocket(`ws://localhost:${port}/ws`);
    const code = await new Promise<number>((resolve) =>
      late.addEventListener('close', (event) => resolve((event as CloseEvent).code)),
    );
    expect(code).toBe(1006);
    expect(accepted).toBe(1);
    open.close();
  });

  it('accepts wss bridge opens as encrypted upgrade sockets', async () => {
    const port = 4109;
    const s = createServer();
    s.on('upgrade', (...args: unknown[]) => {
      const req = args[0] as { headers: Record<string, string> };
      const socket = args[1] as {
        encrypted: boolean;
        write(chunk: string | Uint8Array): boolean;
      };
      expect(socket.encrypted).toBe(true);
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Connection: Upgrade',
          'Upgrade: websocket',
          `Sec-WebSocket-Accept: ${acceptKey(req.headers['sec-websocket-key']!)}`,
          '',
          '',
        ].join('\r\n'),
      );
    });
    await listenOn(s, port);

    const ws = new BridgedWebSocket(`wss://localhost:${port}/secure`);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('wss bridge failed to open')), {
        once: true,
      });
    });

    ws.close();
    s.close();
  });

  it('emits upgrade for bridged WebSocket opens and carries RFC6455 frames', async () => {
    const port = 4101;
    const s = createServer();
    const requestArgs: unknown[][] = [];
    s.on('request', (...args: unknown[]) => {
      requestArgs.push(args);
    });
    const upgradeArgs: unknown[][] = [];
    s.on('upgrade', async (...args: unknown[]) => {
      upgradeArgs.push(args);
      const req = args[0] as { headers: Record<string, string>; url: string };
      const socket = args[1] as {
        write(chunk: string | Uint8Array): boolean;
        on(event: 'data', cb: (chunk: Uint8Array) => void): void;
      };
      const head = args[2] as Uint8Array;
      expect(req.url).toBe('/socket?room=1');
      expect(req.headers.upgrade).toBe('websocket');
      expect(req.headers.origin).toBeUndefined();
      const connection = req.headers.connection;
      expect(connection).toBeDefined();
      expect(connection?.toLowerCase()).toContain('upgrade');
      expect(head.byteLength).toBe(0);

      const protocol = req.headers['sec-websocket-protocol']
        ?.split(',')
        .map((part) => part.trim())
        .find((part) => part.length > 0);
      const headers = [
        'HTTP/1.1 101 Switching Protocols',
        'Connection: Upgrade',
        'Upgrade: websocket',
        `Sec-WebSocket-Accept: ${acceptKey(req.headers['sec-websocket-key']!)}`,
      ];
      if (protocol) headers.push(`Sec-WebSocket-Protocol: ${protocol}`);
      socket.write(`${headers.join('\r\n')}\r\n\r\n`);
      socket.on('data', (chunk) => {
        const frame = parseClientFrame(Buffer.from(chunk));
        if (frame.opcode === 0x1 && frame.payload.toString('utf8') === 'ping') {
          socket.write(encodeServerFrame(0x1, Buffer.from('po'), { fin: false }));
          socket.write(encodeServerFrame(0x0, Buffer.from('ng')));
        }
      });
    });

    await listenOn(s, port);

    const ws = new BridgedWebSocket(`ws://localhost:${port}/socket?room=1`, 'chat');
    const seen: string[] = [];
    ws.addEventListener('message', (e) => seen.push(String((e as MessageEvent).data)));
    await new Promise<void>((resolve) =>
      ws.addEventListener('open', () => resolve(), { once: true }),
    );
    expect(ws.protocol).toBe('chat');
    ws.send('ping');
    await waitFor(() => seen.includes('pong'));

    expect(requestArgs).toHaveLength(0);
    expect(upgradeArgs).toHaveLength(1);
    ws.close();
    s.close();
  });

  it('routes concurrent upgrade connections to one server without cross-talk', async () => {
    const port = 4109;
    const s = createServer();
    // Per-connection echo: each upgrade gets its own socket; the server's
    // cid-keyed upgradeSockets map must keep the two clients' frames apart.
    s.on('upgrade', (...args: unknown[]) => {
      const req = args[0] as { headers: Record<string, string> };
      const socket = args[1] as {
        write(chunk: string | Uint8Array): boolean;
        on(event: 'data', cb: (chunk: Uint8Array) => void): void;
      };
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Connection: Upgrade',
          'Upgrade: websocket',
          `Sec-WebSocket-Accept: ${acceptKey(req.headers['sec-websocket-key']!)}`,
          '',
          '',
        ].join('\r\n'),
      );
      socket.on('data', (chunk) => {
        const frame = parseClientFrame(Buffer.from(chunk));
        if (frame.opcode === 0x1) {
          socket.write(
            encodeServerFrame(0x1, Buffer.from(`echo:${frame.payload.toString('utf8')}`)),
          );
        }
      });
    });
    await listenOn(s, port);

    const a = new BridgedWebSocket(`ws://localhost:${port}/a`);
    const b = new BridgedWebSocket(`ws://localhost:${port}/b`);
    const aSeen: string[] = [];
    const bSeen: string[] = [];
    a.addEventListener('message', (e) => aSeen.push(String((e as MessageEvent).data)));
    b.addEventListener('message', (e) => bSeen.push(String((e as MessageEvent).data)));
    await Promise.all([
      new Promise<void>((r) => a.addEventListener('open', () => r(), { once: true })),
      new Promise<void>((r) => b.addEventListener('open', () => r(), { once: true })),
    ]);

    a.send('aaa');
    b.send('bbb');
    await waitFor(() => aSeen.length > 0 && bSeen.length > 0);

    expect(aSeen).toEqual(['echo:aaa']);
    expect(bSeen).toEqual(['echo:bbb']);
    a.close();
    b.close();
    s.close();
  });

  it('rejects invalid server-to-client RFC6455 frames loudly', async () => {
    const port = 4107;
    const s = createServer();
    s.on('upgrade', (...args: unknown[]) => {
      const req = args[0] as { headers: Record<string, string> };
      const socket = args[1] as {
        write(chunk: string | Uint8Array): boolean;
        on(event: 'error', cb: () => void): void;
      };
      socket.on('error', () => {});
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Connection: Upgrade',
          'Upgrade: websocket',
          `Sec-WebSocket-Accept: ${acceptKey(req.headers['sec-websocket-key']!)}`,
          '',
          '',
        ].join('\r\n'),
      );
      socket.write(encodeServerFrame(0x1, Buffer.from('masked'), { masked: true }));
    });
    await listenOn(s, port);

    const ws = new BridgedWebSocket(`ws://localhost:${port}/socket`);
    const closeEvent = await new Promise<CloseEvent>((resolve) =>
      ws.addEventListener('close', (event) => resolve(event as CloseEvent), { once: true }),
    );

    expect(closeEvent.code).toBe(1002);
    expect(closeEvent.reason).toContain('masked websocket frame from server');
    s.close();
  });

  it('does not silently route upgrade-shaped HTTP requests through request', async () => {
    const port = 4102;
    const s = createServer();
    const requestArgs: unknown[][] = [];
    const upgradeArgs: unknown[][] = [];
    s.on('request', (...args: unknown[]) => requestArgs.push(args));
    s.on('upgrade', (...args: unknown[]) => upgradeArgs.push(args));
    await listenOn(s, port);

    const response = await dispatchToPort(
      port,
      new Request(`http://preview.local:${port}/socket`, {
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
        },
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain('WebSocket upgrade requires');
    expect(requestArgs).toHaveLength(0);
    expect(upgradeArgs).toHaveLength(0);
    s.close();
  });
});

function acceptKey(key: string): string {
  return createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
}

function parseClientFrame(buf: Buffer): { opcode: number; payload: Buffer } {
  const opcode = buf[0]! & 0x0f;
  const masked = (buf[1]! & 0x80) !== 0;
  let len = buf[1]! & 0x7f;
  let off = 2;
  if (len === 126) {
    len = (buf[2]! << 8) | buf[3]!;
    off = 4;
  } else if (len === 127) {
    len = Number(buf.readBigUInt64BE(2));
    off = 10;
  }
  const maskOff = off;
  if (masked) off += 4;
  const payload = Buffer.from(buf.subarray(off, off + len));
  if (masked) {
    for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ buf[maskOff + (i % 4)]!;
  }
  return { opcode, payload };
}

function encodeServerFrame(
  opcode: number,
  payload: Buffer,
  opts: { fin?: boolean; masked?: boolean } = {},
): Buffer {
  if (payload.length >= 126) throw new Error('test frame helper only supports short payloads');
  if (!opts.masked) {
    return Buffer.concat([
      Buffer.from([(opts.fin === false ? 0 : 0x80) | opcode, payload.length]),
      payload,
    ]);
  }
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] = masked[i]! ^ mask[i % 4]!;
  return Buffer.concat([
    Buffer.from([(opts.fin === false ? 0 : 0x80) | opcode, 0x80 | payload.length]),
    mask,
    masked,
  ]);
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for condition');
}

describe('server.close() — waits for the answer, not for its reader', () => {
  const PART = new Uint8Array(65_536);
  const serve = async (
    answer: (res: ServerResponse) => void,
  ): Promise<{ response: Response; closed: () => boolean }> => {
    const server = createServer((_req, res) => answer(res)).listen(0);
    const { port } = server.address() as { port: number };
    const response = await dispatchToPort(port, new Request(`http://localhost:${port}/`));
    let closed = false;
    server.close(() => {
      closed = true;
    });
    return { response, closed: () => closed };
  };
  const parts = async (res: ServerResponse): Promise<void> => {
    for (let i = 0; i < 16; i++)
      if (!res.write(PART))
        await new Promise<void>((resolve) => res.once('drain', () => resolve()));
    res.end();
  };

  it('a reader that takes parts in time holds it to the last one, and gets them all', async () => {
    const { response, closed } = await serve((res) => void parts(res));
    const reader = response.body!.getReader();
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (bytes < PART.length * 8) expect(closed()).toBe(false);
      bytes += value.byteLength;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(bytes).toBe(PART.length * 16);
    await vi.waitFor(() => expect(closed()).toBe(true));
  });

  it('a slow reader that takes parts for longer than the limit holds it to the last one', async () => {
    const { response, closed } = await serve((res) => {
      for (let i = 0; i < 10; i++) res.write(PART);
      res.once('drain', () => res.end('tail'));
    });
    const reader = response.body!.getReader();
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes < PART.length * 9) expect(closed()).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    expect(bytes).toBe(PART.length * 10 + 4);
    await vi.waitFor(() => expect(closed()).toBe(true));
  });

  it('a reader that comes after close() finished gets all of it', async () => {
    const { response, closed } = await serve((res) => res.end(new Uint8Array(PART.length * 16)));
    await vi.waitFor(() => expect(closed()).toBe(true));
    expect((await response.arrayBuffer()).byteLength).toBe(PART.length * 16);
  });

  it('a reader that stayed away holds it no longer, and still gets all of it', async () => {
    const { response, closed } = await serve((res) => void parts(res));
    await vi.waitFor(() => expect(closed()).toBe(true), 5_000);
    expect((await response.arrayBuffer()).byteLength).toBe(PART.length * 16);
  });
});

describe('a Content-Length reached without end()', () => {
  it("ends the body, and the client that left with it does not cut the program's end()", async () => {
    const events: string[] = [];
    const server = createServer((_req, res) => {
      for (const event of ['finish', 'close']) res.on(event, () => events.push(event));
      res.setHeader('Content-Length', 5);
      res.write('whole');
      // On its way as the client leaves. One 5 ms later is cut: parity `http/server-whole-reply-unended`.
      client.signal.addEventListener('abort', () => setImmediate(() => res.end()));
    }).listen(0);
    const { port } = server.address() as { port: number };
    const client = new AbortController();
    const request = new Request(`http://localhost:${port}/`, { signal: client.signal });
    expect(await (await dispatchToPort(port, request)).text()).toBe('whole');
    client.abort();
    await vi.waitFor(() => expect(events).toEqual(['finish', 'close']));
    await new Promise((resolve) => server.close(resolve));
  });

  // Node 24.16.0, its client gone at the same place: one turn is in time, three are not.
  it.each([
    [1, ['finish', 'close']],
    [3, ['close', 'finish']],
  ])('end() %i turns after it left, however long a turn takes', async (turns, order) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // The thread was held: every timer due by now comes before the next immediate.
    const busy = () => vi.advanceTimersByTime(20);
    const events: string[] = [];
    const client = new AbortController();
    const server = createServer((_req, res) => {
      for (const event of ['finish', 'close']) res.on(event, () => events.push(event));
      res.setHeader('Content-Length', 5);
      res.write('whole');
      const end = (left: number): unknown =>
        setImmediate(() => {
          if (left === 1) return res.end();
          end(left - 1);
          busy();
        });
      client.signal.addEventListener('abort', () => end(turns));
    }).listen(0);
    const { port } = server.address() as { port: number };
    const request = new Request(`http://localhost:${port}/`, { signal: client.signal });
    await (await dispatchToPort(port, request)).text();
    client.abort();
    busy();
    while (events.length < 2) await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(order);
    await new Promise((resolve) => server.close(resolve));
  });

  it("does so after 'drain' when the body fills the queue", async () => {
    const events: string[] = [];
    const server = createServer((_req, res) => {
      res.setHeader('Content-Length', 200_000);
      expect(res.write(new Uint8Array(200_000), () => events.push('written'))).toBe(false);
      res.on('drain', () => events.push('drain'));
    }).listen(0);
    const { port } = server.address() as { port: number };
    const response = await dispatchToPort(port, new Request(`http://localhost:${port}/`));
    expect((await response.arrayBuffer()).byteLength).toBe(200_000);
    expect(events).toEqual(['drain', 'written']);
    await new Promise((resolve) => server.close(resolve));
  });
});

it.each([
  ['Content-Length', '200 OK\r\nContent-Length: 13', ['abc\r\n0\r\n\r\n', 'xyz']],
  ['no framing', '200 OK', ['abc\r\n0\r\n\r\n', 'xyz']],
  [
    'a chunk',
    '200 OK\r\nTransfer-Encoding: chunked',
    ['d\r\nabc\r\n0\r\n\r\n', 'xyz\r\n0\r\n\r\n'],
  ],
  ['another coding', '200 OK\r\nTransfer-Encoding: foo:chunked', ['0\r\n\r\n', 'tail']],
])('a raw reply of net.Server is whole by its end alone: %s', async (_name, head, writes) => {
  const server = net.createServer((socket) => {
    socket.once('data', async () => {
      socket.write(`HTTP/1.1 ${head}\r\n\r\n`);
      for (const bytes of writes) {
        socket.write(bytes);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      socket.end();
    });
  });
  server.listen(0);
  const { port } = server.address() as { port: number };
  const response = await dispatchToPort(port, new Request(`http://localhost:${port}/`));
  expect(await response.text()).toBe(writes.join(''));
  await new Promise((resolve) => server.close(resolve));
});

it.each(['Content-Length: 2', 'Transfer-Encoding: x'])(
  "a raw server hears its client leave after its own 'finish' (%s)",
  async (framing) => {
    const events: string[] = [];
    const server = net.createServer((socket) => {
      for (const event of ['finish', 'end', 'close']) socket.on(event, () => events.push(event));
      socket.once('data', () => socket.end(`HTTP/1.1 200 OK\r\n${framing}\r\n\r\nok`));
    });
    server.listen(0);
    const { port } = server.address() as { port: number };
    const response = await dispatchToPort(port, new Request(`http://localhost:${port}/`));
    expect(await response.text()).toBe('ok');
    await vi.waitFor(() => expect(events).toEqual(['finish', 'end', 'close']));
    await new Promise((resolve) => server.close(resolve));
  },
);

it('a raw server hears an upload as it arrives', async () => {
  let read = '';
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      read += String(chunk);
      if (read.endsWith('last')) socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
    });
  });
  server.listen(0);
  const { port } = server.address() as { port: number };
  const headers = { 'Content-Length': 9 };
  const options = { port, host: '127.0.0.1', method: 'POST', agent: false as const, headers };
  const req = httpDefault.request(options);
  const answered = new Promise((resolve) => req.on('response', resolve));
  req.write('first');
  await vi.waitFor(() => expect(read).toMatch(/first$/));
  req.end('last');
  ((await answered) as IncomingMessageFromFetch).resume();
  await new Promise((resolve) => server.close(resolve));
});

it.each([
  { by: 'end()', whole: (res: ServerResponse) => res.end('whole'), heard: [] },
  {
    by: 'its Content-Length',
    whole: (res: ServerResponse) => res.writeHead(200, { 'Content-Length': 5 }).write('whole'),
    heard: ['aborted', 'ECONNRESET', 'complete false'],
  },
])('an upload its client left at an answer whole by $by is cut', async ({ whole, heard }) => {
  const events: string[] = [];
  const server = createServer((req, res) => {
    req.on('data', () => {});
    for (const event of ['aborted', 'end']) req.on(event, () => events.push(event));
    req.on('error', (error) => events.push(String((error as NodeJS.ErrnoException).code)));
    req.on('close', () => events.push(`complete ${req.complete}`));
    whole(res);
  }).listen(0);
  const { port } = server.address() as { port: number };
  const req = httpDefault.request({ port, host: '127.0.0.1', method: 'POST', agent: false });
  const left = new Promise((resolve) => req.on('close', resolve));
  req.on('response', (res) => (res as IncomingMessageFromFetch).resume());
  req.on('error', () => {});
  req.write('part');
  await left;
  await new Promise((resolve) => server.close(resolve));
  await vi.waitFor(() => expect(events).toEqual(heard));
});

it.each(['part', ''])(
  'an upload whole by its Content-Length ends for the server before end(): "%s"',
  async (body) => {
    const ended = vi.fn();
    const server = createServer((req, res) => {
      req.on('end', () => ended(req.complete)).resume();
      res.end('ok');
    }).listen(0);
    const { port } = server.address() as { port: number };
    const headers = { 'Content-Length': body.length };
    const options = { port, host: '127.0.0.1', method: 'POST', agent: false as const, headers };
    const req = httpDefault.request(options);
    req.on('response', (res) => {
      (res as IncomingMessageFromFetch).on('end', () => req.end()).resume();
    });
    if (body) req.write(body);
    else req.flushHeaders();
    await vi.waitFor(() => expect(ended).toHaveBeenCalledWith(true));
    await new Promise((resolve) => server.close(resolve));
  },
);

it.each([200, 404])(
  'HEAD %i without a length: its client leaves a pooled connection',
  async (status) => {
    const events: string[] = [];
    const server = createServer((_req, res) => {
      res.on('close', () => events.push('close'));
      res.writeHead(status);
      res.flushHeaders();
    }).listen(0);
    const { port } = server.address() as { port: number };
    const agent = new httpDefault.Agent({ keepAlive: true });
    httpDefault
      .request({ port, host: '127.0.0.1', method: 'HEAD', agent }, (res) => res.resume())
      .end();
    await vi.waitFor(() => expect(events).toEqual(['close']));
    await new Promise((resolve) => server.close(resolve));
  },
);
