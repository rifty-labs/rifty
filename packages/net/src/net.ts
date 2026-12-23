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
 * Socket.prototype.connect throws for raw connections.
 */

import {
  Duplex,
  EventEmitter,
  NotImplementedError,
  deferTask,
  deferTick,
  getDefaultHighWaterMark,
  primordials,
  unpooledConcat,
  unpooledCopy,
} from '@riftydev/io';
import {
  abandonClaim,
  claimPort,
  claimWon,
  isPortClaimed,
  releasePort,
} from './cross-realm/port-claim.ts';
import { connectHttp, hasIntent } from './http/agent-connect.ts';
import { connResetException } from './http/client-connection.ts';
import { invalidArgType, invalidArgValue, nodeError, received } from './http/client-headers.ts';
import {
  DirectSocket,
  handleCompletion,
  loopTask,
  peerEOF,
  responseTick,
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
  holdLoop,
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

export class HttpFramedSocket extends Duplex {
  remoteAddress = '127.0.0.1';
  localAddress = '127.0.0.1';
  remotePort = 0;
  localPort = 0;

  constructor(writable = true, from: { allowHalfOpen?: boolean; highWaterMark?: number } = {}) {
    const { allowHalfOpen = false, highWaterMark } = from;
    const options = { allowHalfOpen, highWaterMark, emitClose: false, writable };
    super(options);
    this.read(0);
  }

  override _read(): void {}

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
    if (this instanceof Socket) responseTick(() => this.emit('close'));
    else responseTick(() => deferTask(() => this.emit('close', !!err)));
  }

  /**
   * Raw TCP connect is not supported — the port registry routes via HTTP
   * `Request`/`Response`, not byte streams. Use `fetch()` for client traffic.
   */
  connect(..._args: unknown[]): never {
    throw new NotImplementedError(
      'net.Socket.connect',
      'browser runtimes cannot open raw TCP sockets; use http/fetch/WebSocket transports',
    );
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
  readonly connecting = false;

  override _final(cb: () => void): void {
    cb();
  }

  override _write(_chunk: unknown, _encoding: string, cb: (err?: Error) => void): void {
    cb(Object.assign(new Error('Socket is closed'), { code: 'ERR_SOCKET_CLOSED' }));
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

/** What `listen` reads. The registry is loopback-only: `host`, `backlog` and `exclusive` change nothing. */
export interface ListenOptions {
  port?: number | string | null;
  host?: string;
  path?: string;
  backlog?: number;
  exclusive?: boolean;
  signal?: AbortSignal;
}

export type ServerOptions = Record<string, unknown>;

/** Answers one request of the port registry: `net.Server` frames it, `http.Server` runs an exchange. */
export const serveRequest = Symbol('serveRequest');
/** The server's port is routable (`true`) or was given up (`false`). */
export const portChanged = Symbol('portChanged');

/** Connections `'close'` waits for: those whose answer is not given. */
const kHolding = Symbol('holding');

type ServerEmitter = InstanceType<typeof EventEmitter>;

/** Node's `net.Server`; `_handle`, `_connections` and `_unref` under Node's names. */
export interface Server extends ServerEmitter {
  _handle: { readonly port: number; bound: boolean } | null;
  _connections: number;
  [kHolding]: number;
  _unref: boolean;
  allowHalfOpen: boolean;
  pauseOnConnect: boolean;
  noDelay: boolean;
  keepAlive: boolean;
  keepAliveInitialDelay: number;
  highWaterMark: number;
  maxConnections?: number;
  readonly listening: boolean;
  listen(port?: unknown, hostnameOrCb?: unknown, backlogOrCb?: unknown, cb?: () => void): this;
  listen(options: ListenOptions, cb?: () => void): this;
  address(): AddressInfo | null;
  close(cb?: (err?: Error) => void): this;
  getConnections(cb: (err: Error | null, count: number) => void): this;
  ref(): this;
  unref(): this;
  _emitCloseIfDrained(): void;
  [serveRequest](request: Request): Promise<Response> | Response;
  [portChanged]?(open: boolean): void;
}

export type ConnectionListener = (socket: HttpFramedSocket) => void;

export interface ServerConstructor {
  new (options?: ServerOptions | ConnectionListener | null, listener?: ConnectionListener): Server;
  (options?: ServerOptions | ConnectionListener | null, listener?: ConnectionListener): Server;
  readonly prototype: Server;
}

const isPipeName = (value: unknown): value is string =>
  typeof value === 'string' && !(Number(value) >= 0);

/** `net.js` `normalizeArgs`: options object, path, or positional port and host. */
function listenOptions(args: readonly unknown[]): ListenOptions {
  const [first, host] = args;
  if (typeof first === 'object' && first !== null) return first;
  if (isPipeName(first)) return { path: first };
  if (args.length === 0) return {};
  return { port: first as number, ...(typeof host === 'string' ? { host } : {}) };
}

function listenArgumentError(options: ListenOptions): Error {
  const known = 'port' in options || 'path' in options;
  return invalidArgValue(
    `argument 'options' ${known ? 'is invalid' : 'must have the property "port" or "path"'}`,
    options,
  );
}

/** `internal/validators.js` `validatePort`, zero allowed. */
function validatePort(port: number | string): number {
  const value = Number(port);
  if (value !== value >>> 0 || value > 0xffff || (typeof port === 'string' && !port.trim())) {
    throw nodeError(
      new RangeError(`options.port should be >= 0 and < 65536. ${received(port)}.`),
      'ERR_SOCKET_BAD_PORT',
    );
  }
  return value;
}

/** `net.js` `addServerAbortSignalOption` */
function closeOnAbort(server: Server, signal: unknown): void {
  if (signal === undefined) return;
  if (!(signal instanceof AbortSignal))
    throw invalidArgType('options.signal', 'an instance of AbortSignal', signal);
  const onAborted = (): void => void server.close();
  if (signal.aborted) {
    deferTick(onAborted);
    return;
  }
  signal.addEventListener('abort', onAborted, { once: true });
  server.once('close', () => signal.removeEventListener('abort', onAborted));
}

/** Bind in the realm's port registry; another realm's owner of the port wins (ADR-0186). */
function bind(server: Server, requested: number): void {
  const refuse = (): void =>
    void server.emit('error', addrInUseError('127.0.0.1', requested) as never);
  if (requested !== 0 && isPortBound(requested)) return void deferTick(refuse);
  // In Node the earlier `listen` has bound: its outcome comes first, and whoever waits for the port
  // hears it before an unheard refusal ends the process.
  if (isPortClaimed(requested)) {
    void claimWon(requested)
      .then(refuse)
      .catch((err) =>
        loopTask(() => {
          throw err;
        }),
      );
    return;
  }
  const handle = { port: requested || allocateEphemeralPort(isPortClaimed), bound: false };
  server._handle = handle;
  const open = (): void => {
    handle.bound = true;
    registerPort(
      handle.port,
      (request) => server[serveRequest](request),
      portRegistrationOwner(server),
      () => !server._unref,
    );
    server[portChanged]?.(true);
  };
  if (requested === 0) {
    open();
    deferTick(() => {
      if (server._handle === handle) server.emit('listening');
    });
    return;
  }
  const claimed = (won: boolean): void => {
    if (server._handle !== handle) {
      if (won) releasePort(requested);
    } else if (won) {
      open();
      server.emit('listening');
    } else {
      server._handle = null;
      refuse();
    }
  };
  // Out of the promise: what a listener throws is the program's `uncaughtException`.
  void claimPort(requested).then((won) => deferTick(() => claimed(won)));
}

/** `'connection'`, then `next`: also after a listener that threw, which is uncaught first. */
export function emitConnection(server: ServerEmitter, socket: Duplex, next: () => void): void {
  try {
    server.emit('connection', socket);
  } catch (err) {
    deferTick(() => {
      throw err;
    });
    deferTick(next);
    return;
  }
  next();
}

interface Connection {
  /** Its peer is gone: it holds the process no longer. */
  readonly release: () => void;
  /** The program gave the whole answer: it holds neither `'close'` nor the process. */
  readonly answered: () => void;
  readonly close: () => void;
}

/**
 * `net.js` `onconnection`: over `maxConnections` the connection is dropped. Else it is the
 * server's, which it keeps from `'close'`, until `close`. It holds the process until `release`:
 * in Node a socket that has read EOF and writes nothing no longer does.
 */
export function openConnection(server: Server, localPort: number): Connection {
  if (server.maxConnections != null && server._connections >= server.maxConnections) {
    const local = { localAddress: '127.0.0.1', localPort, localFamily: 'IPv4' };
    const remote = { remoteAddress: '127.0.0.1', remotePort: 0, remoteFamily: 'IPv4' };
    server.emit('drop', { ...local, ...remote } as never);
    throw connResetException('socket hang up');
  }
  server._connections++;
  server[kHolding]++;
  const release = holdLoop();
  let holds = true;
  const answered = (): void => {
    if (!holds) return;
    holds = false;
    release();
    server[kHolding]--;
    server._emitCloseIfDrained();
  };
  const close = (): void => {
    server._connections--;
    answered();
  };
  return { release, answered, close };
}

/** `util.inherits` with statics; bundlers rename a function, a program sees Node's name. */
export function inheritServer(Server: { prototype: object }, Base: { prototype: object }): void {
  Object.setPrototypeOf(Server.prototype, Base.prototype);
  Object.setPrototypeOf(Server, Base);
  Object.defineProperty(Server, 'name', { value: 'Server', configurable: true });
}

/** `net.js:1838`, a constructor function: `net.Server()` and `Server.call(this)` run as in Node. */
function defineServer(): ServerConstructor {
  function Server(
    this: Server,
    options?: ServerOptions | ConnectionListener | null,
    connectionListener?: ConnectionListener,
  ): Server | undefined {
    if (!(this instanceof Server))
      return new (Server as unknown as ServerConstructor)(options, connectionListener);
    EventEmitter.call(this);
    const listener = typeof options === 'function' ? options : connectionListener;
    if (typeof options !== 'object' && typeof options !== 'function' && options !== undefined)
      throw invalidArgType('options', 'of type object', options);
    if (typeof listener === 'function') this.on('connection', listener as never);
    const opts: ServerOptions = typeof options === 'function' ? {} : { ...options };
    for (const key of ['keepAliveInitialDelay', 'highWaterMark']) {
      if (opts[key] !== undefined && typeof opts[key] !== 'number')
        throw invalidArgType(`options.${key}`, 'of type number', opts[key]);
    }
    for (const key of ['pauseOnConnect', 'blockList']) {
      if (opts[key])
        throw new NotImplementedError(
          `net.createServer.options.${key}`,
          'a connection is one HTTP-framed request from this browser, not a TCP peer',
        );
    }
    const highWaterMark = opts.highWaterMark as number | undefined;
    this._handle = null;
    this._connections = 0;
    this[kHolding] = 0;
    this._unref = false;
    this.allowHalfOpen = Boolean(opts.allowHalfOpen);
    this.pauseOnConnect = false;
    this.noDelay = Boolean(opts.noDelay);
    this.keepAlive = Boolean(opts.keepAlive);
    this.keepAliveInitialDelay = ~~(Math.max(0, Number(opts.keepAliveInitialDelay ?? 0)) / 1000);
    this.highWaterMark =
      highWaterMark === undefined || highWaterMark < 0
        ? getDefaultHighWaterMark(false)
        : highWaterMark;
    return undefined;
  }
  inheritServer(Server, EventEmitter);
  const proto = Server.prototype as Server;

  proto.listen = function listen(this: Server, ...args: unknown[]): Server {
    const options = listenOptions(args);
    const callback = args.at(-1);
    if (this._handle) {
      throw nodeError(
        new Error('Listen method has been called more than once without closing.'),
        'ERR_SERVER_ALREADY_LISTEN',
      );
    }
    if (typeof callback === 'function') this.once('listening', callback as never);
    for (const key of ['_handle', 'handle', 'fd'] as const) {
      if ((options as ServerOptions)[key] != null)
        throw new NotImplementedError(`net.Server.listen.${key}`, 'there is no OS socket to adopt');
    }
    closeOnAbort(this, options.signal);
    const { port, path } = options;
    if (
      args.length === 0 ||
      typeof args[0] === 'function' ||
      (port === undefined && 'port' in options) ||
      port === null
    ) {
      options.port = 0;
      bind(this, 0);
    } else if (typeof port === 'number' || typeof port === 'string') {
      bind(this, validatePort(port));
    } else if (isPipeName(path)) {
      throw new NotImplementedError(
        'net.Server.listen.path',
        'the browser has no Unix sockets or named pipes; listen on a port',
      );
    } else throw listenArgumentError(options);
    return this;
  } as Server['listen'];

  /** Node reads it from the handle; a port still being claimed (ADR-0186) is not listening yet. */
  Object.defineProperty(proto, 'listening', {
    configurable: true,
    enumerable: true,
    get(this: Server): boolean {
      return this._handle?.bound ?? false;
    },
  });

  proto.address = function address() {
    return this._handle?.bound ? createVirtualAddressInfo(this._handle.port) : null;
  };

  proto.getConnections = function getConnections(cb) {
    deferTick(() => cb(null, this._connections));
    return this;
  };

  /** `'close'` waits for the connections in flight, as in Node. */
  proto.close = function close(cb) {
    const handle = this._handle;
    if (typeof cb === 'function') {
      const stopped = (): void =>
        cb(nodeError(new Error('Server is not running.'), 'ERR_SERVER_NOT_RUNNING'));
      this.once('close', handle ? (cb as () => void) : stopped);
    }
    this._handle = null;
    if (handle && !handle.bound) abandonClaim(handle.port);
    if (handle?.bound) {
      releasePort(handle.port); // stop answering cross-realm claims (ADR-0186 D4)
      unregisterPort(handle.port);
      this[portChanged]?.(false);
    }
    this._emitCloseIfDrained();
    return this;
  };

  proto._emitCloseIfDrained = function _emitCloseIfDrained() {
    if (this._handle || this[kHolding] > 0) return;
    deferTick(() => this.emit('close'));
  };

  proto.ref = function ref() {
    this._unref = false;
    return this;
  };

  proto.unref = function unref() {
    this._unref = true;
    return this;
  };

  Object.assign(proto, {
    async [primordials.SymbolAsyncDispose](this: Server): Promise<void> {
      if (!this._handle) return;
      await new Promise<void>((resolve, reject) => {
        this.close((err) => (err ? reject(err) : resolve()));
      });
    },
  });

  proto[serveRequest] = async function serveFramed(this: Server, request) {
    const connection = openConnection(this, this._handle?.port ?? 0);
    const socket = new HttpFramedSocket(true, this);
    // Resolve from a 'response' event, else synthesise a Response from socket writes.
    const response = new Promise<Response | Uint8Array[]>((resolve) => {
      const writes: Uint8Array[] = [];
      const isWhole = wholeReply(request.method);
      socket.on('write', (chunk) => {
        writes.push(chunk as Uint8Array);
        if (isWhole(chunk as Uint8Array)) resolve(writes);
      });
      socket.once('response', (res) => resolve(res as Response));
      // end(data) submitted its bytes even if destroy cancelled finish.
      const settle = () => resolve(socket.writableEnded ? writes : []);
      socket.once('finish', settle);
      socket.once('close', settle);
    });
    try {
      await new Promise<void>((resolve) => emitConnection(this, socket, resolve));
      // Feed raw request bytes through the socket for the HTTP server to parse.
      const headers: string[] = [];
      for (const [k, v] of request.headers) headers.push(`${k}: ${v}`);
      const u = new URL(request.url);
      const head = `${request.method} ${u.pathname + u.search} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`;
      socket.push(UTF8_ENCODER.encode(head));
      const upload = request.body?.getReader();
      const over = new Promise<undefined>((resolve) => {
        for (const event of ['finish', 'close']) socket.once(event, () => resolve(undefined));
      });
      let broke: unknown;
      // To the end also after a reply that did not end the socket. One that is done hears no more.
      const fed = (async () => {
        try {
          while (upload) {
            const next = await Promise.race([upload.read(), over]);
            if (!next || next.done) break;
            if (next.value.byteLength > 0) socket.push(next.value);
          }
          const left = (): void => peerEOF(socket);
          if (request.signal.aborted) left();
          else request.signal.addEventListener('abort', left, { once: true });
        } catch (err) {
          // The client left in the middle of its upload.
          broke = err;
          peerEOF(socket);
        }
      })();
      const reply = await response;
      if (broke) throw broke;
      // The client leaves with the reply: after the program's `end()` that gave it.
      void fed.then(() => socket.writableEnded && over).then(() => peerEOF(socket));
      return Array.isArray(reply) ? framedReply(reply) : reply;
    } finally {
      connection.close();
    }
  };

  return Server as unknown as ServerConstructor;
}

export const Server: ServerConstructor = /* @__PURE__ */ defineServer();

/** `100`, `102`, `103`: heads before the one of the reply. */
const INTERIM = /^(?:HTTP\/1\.\d 1(?!01)\d\d\b[^\r\n]*\r\n(?:[^\r\n]+\r\n)*\r\n)+/;

/** Whether the bytes so far are the whole reply by its own framing: a client waits for no more. */
function wholeReply(method: string): (bytes: Uint8Array) => boolean {
  let text = '';
  let chunked = false;
  /** Bytes still due of the body, or of the chunk at hand with its CRLF. */
  let due: number | undefined;
  return (bytes) => {
    text += unpooledCopy(bytes).toString('latin1');
    if (due === undefined) {
      text = text.replace(INTERIM, '');
      const end = text.indexOf('\r\n\r\n') + 4;
      if (end < 4) return false;
      const head = text.slice(0, end);
      text = text.slice(end);
      if (method === 'HEAD' || /^HTTP\/1\.\d (204|304)\b/.test(head)) return true;
      // Its last coding is the one that counts.
      const coding = head.match(/\r\ntransfer-encoding:[^\r\n]*/gi)?.at(-1);
      chunked = /[:,][ \t]*chunked *$/i.test(coding ?? '');
      const length = /\r\ncontent-length:[ \t]*(\d+)[ \t]*\r\n/i.exec(head)?.[1];
      due = chunked ? 0 : Number(length ?? Number.POSITIVE_INFINITY);
    }
    for (;;) {
      const here = Math.min(due, text.length);
      due -= here;
      text = text.slice(here);
      if (!chunked || due > 0) return due === 0;
      const size = /^([0-9a-f]+)[^\r\n]*\r\n/i.exec(text);
      if (!size) return false;
      const length = Number.parseInt(size[1] as string, 16);
      // The last one: kept with its trailers until they are whole.
      if (length === 0) return /^[^\r\n]+\r\n(?:[^\r\n]+\r\n)*\r\n/.test(text);
      due = length + 2;
      text = text.slice(size[0].length);
    }
  };
}

/** Building a fetch response can throw. Keep it on the exchange's promise. */
export function framedReply(chunks: Uint8Array[]): Response {
  const written = unpooledConcat(chunks);
  // One character per byte: the body stays bytes.
  const text = written.toString('latin1').replace(INTERIM, '');
  if (!text) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  const all = written.subarray(written.byteLength - text.length);
  const sep = text.indexOf('\r\n\r\n');
  if (sep === -1) return new Response(all as unknown as BodyInit, { status: 200 });
  const lines = text.slice(0, sep).split('\r\n');
  const [, code = 200, ...reason] = (lines[0] ?? '').split(' ');
  const status = Number(code);
  const headers = new Headers();
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  const body = status === 204 || status === 205 || status === 304 ? null : all.subarray(sep + 4);
  return new Response(body as BodyInit | null, { status, statusText: reason.join(' '), headers });
}

export function createServer(
  options?: ServerOptions | ConnectionListener | null,
  connectionListener?: ConnectionListener,
): Server {
  return new Server(options, connectionListener);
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
