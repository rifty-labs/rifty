/**
 * `node:net` over the port registry.
 *
 * The full TCP model doesn't fit a browser. What this module actually exposes
 * is an **HTTP-framed** socket: the connection handler receives the request
 * serialised as HTTP/1.1 wire bytes and the writes back are parsed as an
 * HTTP/1.1 response. This is NOT a general raw TCP socket. Per ADR-0017, the
 * class is named `HttpFramedSocket` to make the framing assumption obvious at
 * the type level — `net.Socket` remains as a deprecated alias that emits a
 * one-shot `console.warn` on writable instantiation.
 *
 * net.connect can open a local HTTP exchange or a registry Duplex.
 * Socket.prototype.connect reports the unsupported raw connection asynchronously.
 */

import {
  Duplex,
  EventEmitter,
  NotImplementedError,
  deferTask,
  unpooledConcat,
  unpooledCopy,
} from '@riftydev/io';
import { claimPort, releasePort } from './cross-realm/port-claim.ts';
import { connectHttp, hasIntent } from './http/agent-connect.ts';
import { connResetException } from './http/client-connection.ts';
import {
  DirectSocket,
  handleCompletion,
  loopTask,
  peerEOF,
  responseTick,
  socketClosedBeforeConnectionError,
  socketClosedError,
} from './http/client-socket.ts';
import { ConnectRefusal, connectRefusal } from './http/connect-options.ts';
import { isLoopbackHost } from './http/loopback.ts';
import { checkShouldUseProxy, parseProxyConfigFromEnv } from './http/proxy-config.ts';
import { connectOptions, registryConnect } from './http/registry-socket.ts';
import { isIP, isIPv4, isIPv6 } from './ip-address.ts';
import { localServer } from './port-registrations.ts';
import {
  addrInUseError,
  allocateEphemeralPort,
  isPortBound,
  portRegistrationOwner,
  registerPort,
  unregisterPort,
} from './registry.ts';
import { type AddressInfo, createVirtualAddressInfo } from './server-address.ts';

// Shared one-shot codecs (default config, non-fatal). One-shot utf8
// encode/decode is stateless, so a module singleton is byte-identical and
// avoids per-call allocation.
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

export class HttpFramedSocket extends Duplex {
  remoteAddress?: string;
  localAddress?: string;
  remotePort?: number;
  localPort?: number;
  private chunks: Uint8Array[] = [];

  constructor(writable = true) {
    const options = { allowHalfOpen: false, emitClose: false, writable };
    super(options);
    if (!(this instanceof Socket)) {
      this.remoteAddress = '127.0.0.1';
      this.localAddress = '127.0.0.1';
      this.remotePort = 0;
      this.localPort = 0;
    }
    this.read(0);
  }

  override _read(): void {}

  override push(chunk: Uint8Array | null): boolean {
    if (chunk && !this.destroyed) this.chunks.push(chunk);
    return super.push(chunk);
  }

  override _write(chunk: Uint8Array, _encoding: string, cb: (err?: Error) => void): void {
    // The collector keeps bytes after the caller can reuse its buffer.
    this.emit('write', unpooledCopy(chunk));
    cb();
  }

  override _final(cb: () => void): void {
    handleCompletion(cb);
  }

  _destroy(err: Error | null, cb: (err: Error | null) => void): void {
    cb(err);
    // Node closes a socket without a handle on the next tick.
    if (this instanceof Socket) {
      const connecting = this.connecting;
      this.connecting = false;
      responseTick(() => (connecting ? this.emit('close', !!err) : this.emit('close')));
    } else responseTick(() => deferTask(() => this.emit('close', !!err)));
  }

  /**
   * Raw TCP connect is not supported — the port registry routes via HTTP
   * `Request`/`Response`, not byte streams. Use `fetch()` for client traffic.
   */
  connect(..._args: unknown[]): this {
    const error = new NotImplementedError(
      'net.Socket.connect',
      'browser runtimes cannot open raw TCP sockets; use http/fetch/WebSocket transports',
    );
    if (!(this instanceof Socket)) throw error;
    // A transport failure arrives after connect returns. A client (e.g. socks)
    // may only then attach its error listener and release its timeout.
    if (this.destroyed) this._undestroy();
    this.connecting = true;
    loopTask(() => this.destroy(error));
    return this;
  }

  collected(): Uint8Array {
    return unpooledConcat(this.chunks);
  }
}

/**
 * Deprecated alias for `HttpFramedSocket`. The name `net.Socket` is misleading
 * because the implementation carries HTTP frames, not raw TCP. Emits a
 * one-shot warning on the first writable instance.
 *
 * @deprecated Use `HttpFramedSocket` to make the framing explicit, or `fetch()`
 *   for client traffic.
 */
let socketDeprecationWarned = false;
export class Socket extends HttpFramedSocket {
  // Node stream core, used by net.js initSocketHandle on reconnect.
  declare _undestroy: () => void;
  connecting = false;

  override _final(cb: () => void): void {
    cb();
  }

  override _write(_chunk: unknown, _encoding: string, cb: (err?: Error) => void): void {
    if (this.connecting) {
      this.once('close', () => cb(socketClosedBeforeConnectionError()));
      return;
    }
    cb(socketClosedError());
  }

  constructor(options?: { writable?: boolean }) {
    super(options?.writable);
    // An unconnected, ended writable side carries no frames (agent-base reserves a slot this way).
    if (options?.writable === false) return;
    if (!socketDeprecationWarned) {
      socketDeprecationWarned = true;
      console.warn(
        '[rifty/net] `net.Socket` is a deprecated alias for `HttpFramedSocket`. ' +
          'The class carries HTTP/1.1-framed bytes, not raw TCP. ' +
          'Update imports to `HttpFramedSocket` or use `fetch()` for client traffic.',
      );
    }
  }
}

/**
 * Subset of Node's `net.ListenOptions` honoured by {@link Server.listen}. Only
 * `port` is read; `host`/`backlog`/`exclusive` are accepted-but-unused for
 * Node-shape parity (rifty is loopback-only — see `request.ts`). Mirrors the
 * `node:http` server's `ListenOptions` so `listen({ port: 0 })` is ephemeral on
 * both surfaces.
 */
export interface NetListenOptions {
  port?: number;
  host?: string;
  backlog?: number;
  exclusive?: boolean;
}

export class Server extends EventEmitter {
  private boundAddress: AddressInfo | null = null;
  private pendingPort: number | null = null;
  private readonly connectionHandler?: (socket: HttpFramedSocket) => void;

  constructor(connectionHandler?: (socket: HttpFramedSocket) => void) {
    super();
    this.connectionHandler = connectionHandler;
  }

  listen(port: number, hostnameOrCb?: string | (() => void), cb?: () => void): this;
  listen(options: NetListenOptions, cb?: () => void): this;
  listen(
    portOrOptions: number | NetListenOptions,
    hostnameOrCb?: string | (() => void),
    cb?: () => void,
  ): this {
    // Accept Node's two `Server.listen` shapes: a bare number, or an options
    // object (`listen({ port }, cb)`). Both extract a numeric port; host is
    // ignored (loopback-only).
    const requested = typeof portOrOptions === 'number' ? portOrOptions : (portOrOptions.port ?? 0);
    const callback = (typeof hostnameOrCb === 'function' ? hostnameOrCb : cb) as
      | (() => void)
      | undefined;
    // Port already bound in this realm → async `'error'` EADDRINUSE, like Node
    // (server returned, no `'listening'`; ADR-0157 review C3). Port 0 = ephemeral,
    // never collides — skip the check for it.
    if (requested !== 0 && isPortBound(requested)) {
      queueMicrotask(() => this.emit('error', addrInUseError('127.0.0.1', requested)));
      return this;
    }
    // `listen(0)` / `listen({ port: 0 })` allocates a virtual ephemeral port from
    // the realm registry, exposed via `address().port` until close (no OS socket).
    const register = (resolvedPort: number): void => {
      this.boundAddress = createVirtualAddressInfo(resolvedPort);
      const handler = async (request: Request): Promise<Response> => {
        const socket = new HttpFramedSocket();
        // Resolve from a 'response' event, else synthesise a Response from socket writes.
        const response = new Promise<Response | Uint8Array[]>((resolve) => {
          const writes: Uint8Array[] = [];
          socket.on('write', (chunk) => writes.push(chunk as Uint8Array));
          socket.once('response', (res) => resolve(res as Response));
          // end(data) submitted its bytes even if destroy cancelled finish.
          const settle = () => resolve(socket.writableEnded ? writes : []);
          socket.once('finish', settle);
          socket.once('close', settle);
        });
        this.emit('connection', socket);
        this.connectionHandler?.(socket);
        // Feed raw request bytes through the socket for the HTTP server to parse.
        const headers: string[] = [];
        for (const [k, v] of request.headers) headers.push(`${k}: ${v}`);
        const body = new Uint8Array(await request.arrayBuffer());
        const u = new URL(request.url);
        const head = `${request.method} ${u.pathname + u.search} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`;
        socket.push(UTF8_ENCODER.encode(head));
        if (body.byteLength > 0) socket.push(body);
        const result = await response;
        peerEOF(socket);
        return Array.isArray(result) ? framedReply(result) : result;
      };
      registerPort(resolvedPort, handler, portRegistrationOwner(this));
    };
    const resolvedPort = requested === 0 ? allocateEphemeralPort() : requested;
    if (requested === 0) {
      register(resolvedPort);
      queueMicrotask(() => {
        this.emit('listening');
        callback?.();
      });
      return this;
    }
    this.pendingPort = resolvedPort;
    void claimPort(resolvedPort).then((won) => {
      if (this.pendingPort !== resolvedPort) {
        if (won) releasePort(resolvedPort);
        return;
      }
      this.pendingPort = null;
      if (won) {
        register(resolvedPort);
        this.emit('listening');
        callback?.();
      } else {
        this.emit('error', addrInUseError('127.0.0.1', resolvedPort));
      }
    });
    return this;
  }

  address(): AddressInfo | null {
    return this.boundAddress === null ? null : { ...this.boundAddress };
  }

  close(cb?: () => void): this {
    if (this.boundAddress !== null) {
      releasePort(this.boundAddress.port); // stop answering cross-realm claims (ADR-0186 D4)
      unregisterPort(this.boundAddress.port);
      this.boundAddress = null;
    }
    this.pendingPort = null;
    queueMicrotask(() => {
      this.emit('close');
      cb?.();
    });
    return this;
  }
}

/** Building a fetch response can throw. Keep it on the exchange's promise. */
function framedReply(chunks: Uint8Array[]): Response {
  const all = unpooledConcat(chunks);
  if (!all.byteLength) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  const text = UTF8_DECODER.decode(all);
  const sep = text.indexOf('\r\n\r\n');
  if (sep === -1) return new Response(all as unknown as BodyInit, { status: 200 });
  const lines = text.slice(0, sep).split('\r\n');
  const status = Number((lines[0] ?? '').split(' ')[1] ?? 200);
  const headers = new Headers();
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    headers.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  const body = status === 204 || status === 205 || status === 304 ? null : text.slice(sep + 4);
  return new Response(body, { status, headers });
}

export function createServer(handler?: (socket: HttpFramedSocket) => void): Server {
  return new Server(handler);
}

export function connect(...args: unknown[]) {
  const options = connectOptions(args, false);
  const host = options?.host || 'localhost';
  if (hasIntent(options)) return connectHttp(options, false);
  const registry = registryConnect(options, false, args.at(-1));
  if (registry) return registry;
  if (
    !options ||
    typeof options !== 'object' ||
    typeof host !== 'string' ||
    host.startsWith('[') ||
    !isLoopbackHost(host) ||
    (options.protocol && options.protocol !== 'http:') ||
    options.secureEndpoint
  ) {
    throw new ConnectRefusal(
      'net.connect',
      'browser runtimes cannot open raw TCP sockets; use http/fetch/WebSocket transports',
    );
  }
  const port = Number(options.port);
  const proxy = options.proxyEnv;
  if (
    proxy &&
    typeof proxy === 'object' &&
    checkShouldUseProxy(parseProxyConfigFromEnv(proxy as Record<string, unknown>, 'http:'), options)
  )
    throw new ConnectRefusal(
      'http.Agent.proxyEnv',
      'the agent connects to its proxy; rifty has no socket to it',
    );
  const refusal = connectRefusal(options, { host, port }, false, options);
  if (refusal) throw refusal;
  const registration = localServer(port);
  if (!registration)
    throw new ConnectRefusal(
      'net.connect',
      'no registered local HTTP server; raw TCP sockets are unavailable',
    );
  const socket = new DirectSocket(port, registration);
  if (options.timeout) socket.setTimeout(options.timeout);
  const listener = args.at(-1);
  if (typeof listener === 'function') socket.once('connect', listener as never);
  loopTask(() => {
    if (socket.destroyed) return;
    if (!socket.route()) {
      socket.destroy(connResetException('socket hang up'));
      return;
    }
    socket.connecting = false;
    socket.emit('connect');
    socket.emit('ready');
  });
  return socket;
}

export const createConnection = connect;

const net = {
  createServer,
  connect,
  createConnection,
  isIP,
  isIPv4,
  isIPv6,
  Server,
  Socket,
  HttpFramedSocket,
};
export default net;
