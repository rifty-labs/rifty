/**
 * `node:net` between the programs of a project: no TCP leaves a browser. A `net.Server`'s connection
 * is a `net.Socket` of bytes (`http/socket.ts`, ADR-0707), at a port or a path. What sends no bytes, a
 * preview or an HTTP client of the platform, comes as an `HttpFramedSocket`: its request as HTTP/1.1
 * wire bytes, what is written back is read as the response.
 */

import {
  Duplex,
  EventEmitter,
  NotImplementedError,
  deferTask,
  deferTick,
  getDefaultHighWaterMark,
  hasPortTable,
  primordials,
  resistingOnceOptions,
  takePort,
  unpooledConcat,
  unpooledCopy,
} from '@riftydev/io';
import {
  asyncContext,
  bindFrame,
  isIP,
  isIPv4,
  isIPv6,
  runInFrame,
  runTurn,
} from '@riftydev/io/internal';
import { Headers, Response } from '@riftydev/io/internal/web-classes';
import { checkBlockList, defineAddressClasses } from './address-classes.ts';
import { autoSelectFamilyDefaults } from './auto-select-family.ts';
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
  type ClientSocket,
  handleCompletion,
  loopTask,
  peerEOF,
  responseTick,
} from './http/client-socket.ts';
import { connectOptions } from './http/socket-peer.ts';
import type { SocketEnds } from './http/socket-peer.ts';
import { Socket } from './http/socket.ts';
import { strict } from './http/strict-tools.ts';
import type { RawExchange } from './http/strict.ts';
import { theirSocket } from './http/their-socket.ts';
import { listenPath } from './path-socket.ts';
import type { Inflow, Pipe } from './pipe.ts';
import { type PortAnswer, type PortRequest, isAskedHere, portHandler } from './port-exchange.ts';
import { type AcceptConnection, type PortHandler, kAccept } from './port-registrations.ts';
import {
  LoopHandle,
  addrInUseError,
  bridgeHold,
  holdLoop,
  isPortBound,
  portRegistrationOwner,
  registerPort,
  takeFreePort,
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
    responseTick(() => deferTask(() => this.emit('close', !!err)));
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

/** What `listen` reads. The registry is loopback-only: `host`, `backlog` and `exclusive` change nothing. */
export interface ListenOptions {
  port?: number | string | null;
  host?: string;
  path?: string;
  readableAll?: boolean;
  writableAll?: boolean;
  backlog?: number;
  exclusive?: boolean;
  signal?: AbortSignal;
}

export type ServerOptions = Record<string, unknown>;

/** Answers one request of the port registry: `net.Server` frames it, `http.Server` runs an exchange. */
export const serveRequest = Symbol('serveRequest');
/**
 * Lets a client in with bytes. A server without it answers requests alone: a client's bytes are read
 * as those (`http/wire.ts`).
 */
export const acceptBytes = Symbol('acceptBytes');
/** The server's port is routable (`true`) or was given up (`false`). */
export const portChanged = Symbol('portChanged');

/** Connections `'close'` waits for: those whose answer is not given. */
const kHolding = Symbol('holding');
/** The handler of its port: its connections are of the program that listened. */
const kServe = Symbol('serve');
/** Of the raw exchanges in flight. Only its end tells a raw reply is whole: `close()` waits for none. */
const kFramed = Symbol('framed');

type ServerEmitter = InstanceType<typeof EventEmitter>;

/** Node's `net.Server`; `_handle`, `_connections` and `_unref` under Node's names. */
export interface Server extends ServerEmitter {
  _handle: { readonly port: number; bound: boolean; readonly pipe?: () => void } | null;
  /** The path last listened on: `address()` keeps it past `close()`. */
  _pipeName?: string;
  _connections: number;
  [kHolding]: number;
  [kServe]?: PortHandler;
  [kFramed]: Set<() => void>;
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
  /** Of a server on a path: the path, a string, as in Node. */
  address(): AddressInfo | null;
  close(cb?: (err?: Error) => void): this;
  getConnections(cb: (err: Error | null, count: number) => void): this;
  ref(): this;
  unref(): this;
  _emitCloseIfDrained(): void;
  [serveRequest](request: PortRequest): Promise<PortAnswer> | PortAnswer;
  /** `ends`: of a connection at a port. */
  [acceptBytes]?(
    pipe: typeof Pipe,
    connection: string,
    realm: string,
    ends: SocketEnds | undefined,
    inflow: Inflow | undefined,
  ): void;
  [portChanged]?(open: boolean): void;
}

export type ConnectionListener = (socket: Socket | HttpFramedSocket) => void;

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
function closeOnAbort(server: Server, signal: AbortSignal | undefined): void {
  if (signal === undefined) return;
  if (signal === null || typeof signal !== 'object' || !('aborted' in signal))
    throw invalidArgType('options.signal', 'an instance of AbortSignal', signal);
  const onAborted = (): void => void server.close();
  if (signal.aborted) {
    deferTick(onAborted);
    return;
  }
  signal.addEventListener('abort', onAborted, resistingOnceOptions());
  server.once('close', () => signal.removeEventListener('abort', onAborted));
}

/** Bind in the realm's port registry; another realm's owner of the port wins (ADR-0731). */
function bind(server: Server, requested: number): void {
  const refuse = (): void =>
    void server.emit('error', addrInUseError('127.0.0.1', requested) as never);
  if (requested !== 0 && isPortBound(requested)) return void deferTick(refuse);
  // In Node the earlier `listen` has bound: its outcome comes first, and whoever waits for the port
  // hears it before an unheard refusal ends the process.
  if (isPortClaimed(requested)) {
    const release = holdLoop(undefined, '');
    void claimWon(requested, release)
      .finally(release)
      .then(refuse)
      .catch((err) =>
        loopTask(() => {
          throw err;
        }),
      );
    return;
  }
  const shared = hasPortTable();
  const use = server[acceptBytes] ? 'bytes' : 'requests';
  const port = requested === 0 ? takeFreePort(use) : takePort(requested, use) ? requested : 0;
  if (port === 0) return void deferTick(refuse);
  const handle = { port, bound: false };
  server._handle = handle;
  // In the async context `listen()` was called in, as Node's connection handles.
  const serve = portHandler(
    bindFrame((request: PortRequest) =>
      // The preview's question before it leads a page to `https:`: no program writes such a request.
      // A server that reads bytes has TLS, or tells itself what they are.
      request.target === undefined && request.url.startsWith('https:')
        ? new Response(null, { status: use === 'bytes' ? 204 : 502 })
        : server[serveRequest](request),
    ),
  );
  if (server[acceptBytes]) Object.assign(serve, { [kAccept]: accepting(server, handle) });
  server[kServe] = serve;
  const open = (): void => {
    handle.bound = true;
    registerPort(
      handle.port,
      serve,
      portRegistrationOwner(server),
      () => !server._unref,
      () => server[portChanged]?.(false),
    );
    server[portChanged]?.(true);
  };
  if (requested === 0 || shared) {
    open();
    deferTick(() => {
      if (server._handle?.bound) server.emit('listening');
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
  void claimPort(requested, serve, claimed);
}

/** `net.js` `server._listen2` of a pipe: bound inside `listen()`, its outcome a tick later. */
function bindPath(server: Server, path: string, options: ListenOptions): void {
  const access = { readable: !!options.readableAll, writable: !!options.writableAll };
  server._pipeName = path;
  const handle: { port: number; bound: boolean; pipe?: () => void } = { port: 0, bound: true };
  try {
    handle.pipe = listenPath(path, access, accepting(server, handle), () => !server._unref);
  } catch (error) {
    if (error instanceof NotImplementedError) {
      server._pipeName = undefined;
      throw error;
    }
    deferTick(() => server.emit('error', error as never));
    return;
  }
  server._handle = handle;
  deferTick(() => {
    if (server._handle) server.emit('listening');
  });
}

/** In the async context of the `listen()`. The pipe is loaded by the first connection. */
function accepting(server: Server, handle: Server['_handle']): AcceptConnection {
  const accept = bindFrame(
    (pipe: typeof Pipe, connection: string, realm: string, ends?: SocketEnds, inflow?: Inflow) =>
      // At a path an `http.Server` reads them too.
      (server[acceptBytes] ?? acceptPipe).call(server, pipe, connection, realm, ends, inflow),
  );
  const loaded = import('./pipe.ts');
  loaded.catch(() => {}); // The first connection tells.
  return async (connection, realm, from, inflow) => {
    const { Pipe } = await loaded;
    const port = handle?.port ?? 0;
    const ends = from && { local: { ...from, port }, remote: from };
    return new Promise((told) =>
      deferTask(() => {
        const open = server._handle === handle;
        told(open);
        if (open) accept(Pipe, connection, realm, ends, inflow);
      }),
    );
  };
}

/** `'connection'`, then `next`: also after a listener that threw, which is uncaught first. */
export function emitConnection(server: ServerEmitter, socket: Duplex, next: () => void): void {
  // Caught inside the turn: a tick told once it is closed runs behind the listener's promise jobs.
  const returned = runTurn(() => {
    try {
      server.emit('connection', socket);
      return true;
    } catch (err) {
      deferTick(() => {
        throw err;
      });
      return false;
    }
  });
  if (returned) next();
  else deferTick(next);
}

const isFull = (server: Server): boolean =>
  server.maxConnections != null && server._connections >= server.maxConnections;

interface Connection {
  /** Ended when its peer is gone. */
  readonly handle: LoopHandle;
  /** The program gave the whole answer: it holds neither `'close'` nor the process. */
  readonly answered: () => void;
  readonly close: () => void;
}

/**
 * `net.js` `onconnection`: over `maxConnections` the connection is dropped. Else it is the
 * server's, which it keeps from `'close'`, until `close`. It holds the process until `handle` ends:
 * in Node a socket that has read EOF and writes nothing no longer does. `request`: what it brought.
 * One of this realm's own client is that client's hold too: no other tells of it.
 */
export function openConnection(
  server: Server,
  localPort: number,
  request?: PortRequest,
): Connection {
  if (isFull(server)) {
    const local = { localAddress: '127.0.0.1', localPort, localFamily: 'IPv4' };
    const remote = { remoteAddress: '127.0.0.1', remotePort: 0, remoteFamily: 'IPv4' };
    runTurn(() => server.emit('drop', { ...local, ...remote } as never));
    throw connResetException('socket hang up');
  }
  server._connections++;
  server[kHolding]++;
  const handle = new LoopHandle(request && isAskedHere(request) ? undefined : server[kServe]);
  let holds = true;
  const answered = (): void => {
    if (!holds) return;
    holds = false;
    handle.end();
    server[kHolding]--;
    server._emitCloseIfDrained();
  };
  const close = (): void => {
    server._connections--;
    answered();
  };
  return { handle, answered, close };
}

/** `net.js` `onconnection` */
const acceptPipe: NonNullable<Server[typeof acceptBytes]> = function (
  this: Server,
  pipe,
  connection,
  realm,
  ends,
  inflow,
) {
  if (isFull(this)) {
    const dropped = Socket.accept(pipe, connection, realm, {}, ends, inflow, () => {});
    const { localAddress, localPort, localFamily } = dropped;
    const { remoteAddress, remotePort, remoteFamily } = dropped;
    dropped.destroy();
    const local = { localAddress, localPort, localFamily };
    this.emit('drop', ends && ({ ...local, remoteAddress, remotePort, remoteFamily } as never));
    return;
  }
  this._connections++;
  this[kHolding]++;
  const { allowHalfOpen, highWaterMark, [kServe]: server } = this;
  const options = { allowHalfOpen, highWaterMark, server };
  const socket = Socket.accept(pipe, connection, realm, options, ends, inflow, () => {
    this._connections--;
    this[kHolding]--;
    this._emitCloseIfDrained();
  });
  Object.assign(socket, { server: this, _server: this });
  emitConnection(this, socket, () => {});
  Socket.answer(socket);
};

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
    if (opts.blockList) checkBlockList(opts.blockList);
    for (const key of ['pauseOnConnect', 'blockList']) {
      if (opts[key])
        throw new NotImplementedError(
          `net.createServer.options.${key}`,
          "not supported: pause the socket in the 'connection' listener",
        );
    }
    const highWaterMark = opts.highWaterMark as number | undefined;
    this._handle = null;
    this._connections = 0;
    this[kHolding] = 0;
    this[kFramed] = new Set();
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
      bindPath(this, path, options);
    } else throw listenArgumentError(options);
    return this;
  } as Server['listen'];

  /** Node reads it from the handle; a port still being claimed (ADR-0731) is not listening yet. */
  Object.defineProperty(proto, 'listening', {
    configurable: true,
    enumerable: true,
    get(this: Server): boolean {
      return this._handle?.bound ?? false;
    },
  });

  proto.address = function address() {
    const handle = this._handle;
    if (handle?.bound && !handle.pipe) return createVirtualAddressInfo(handle.port);
    return (this._pipeName as unknown as AddressInfo | undefined) ?? null;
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
    for (const unhold of this[kFramed]) unhold();
    this._handle = null;
    if (handle && !handle.bound) abandonClaim(handle.port);
    if (handle?.pipe) handle.pipe();
    else if (handle?.bound) {
      releasePort(handle.port);
      unregisterPort(handle.port);
    }
    // Node tells it as the last open connection closes, never in the closer's store: here in none.
    const frame = this._connections > 0 ? null : asyncContext.c;
    runInFrame(frame, this._emitCloseIfDrained, this, []);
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

  proto[acceptBytes] = acceptPipe;

  proto[serveRequest] = async function serveFramed(this: Server, request) {
    const connection = openConnection(this, this._handle?.port ?? 0, request);
    const socket = new HttpFramedSocket(true, this);
    const unhold = (): void => {
      if (socket.writableEnded) return;
      connection.answered();
      bridgeHold.get(request)?.();
    };
    // Resolve from a 'response' event, else read the answer from socket writes.
    const response = new Promise<Response | Uint8Array[]>((resolve) => {
      const writes: Uint8Array[] = [];
      socket.on('write', (chunk) =>
        raw ? raw.write(chunk as Uint8Array) : writes.push(chunk as Uint8Array),
      );
      socket.once('response', (res) => resolve(res as Response));
      // end(data) submitted its bytes even if destroy cancelled finish.
      const settle = () => resolve(socket.writableEnded ? writes : []);
      socket.once('finish', settle);
      socket.once('close', settle);
    });
    let raw: RawExchange | undefined;
    try {
      // A program's client reads the answer as Node's parser does.
      if (request.target !== undefined)
        raw = (await strict()).rawExchange(request, () => socket.destroy());
      // From here `close()` waits for it no more: before, the server has not had it.
      this[kFramed].add(unhold);
      await new Promise<void>((resolve) => emitConnection(this, socket, resolve));
      // Feed raw request bytes through the socket for the HTTP server to parse.
      const headers: string[] = [];
      for (const [k, v] of request.headers) headers.push(`${k}: ${v}`);
      const u = new URL(request.url);
      const head = `${request.method} ${request.target ?? u.pathname + u.search} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`;
      runTurn(() => socket.push(raw ? raw.head(head) : UTF8_ENCODER.encode(head)));
      const upload = (raw ?? request).body?.getReader();
      const over = new Promise<undefined>((resolve) => {
        for (const event of ['finish', 'close']) socket.once(event, () => resolve(undefined));
      });
      let broke: unknown;
      // A socket that is done hears no more.
      const fed = (async () => {
        try {
          while (upload) {
            const next = await Promise.race([upload.read(), over]);
            if (!next || next.done) break;
            const { value } = next;
            if (value.byteLength > 0) runTurn(() => socket.push(value));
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
      void fed.then(() => peerEOF(socket));
      if (!Array.isArray(reply)) return reply;
      return raw ? raw.end() : framedReply(reply);
    } finally {
      this[kFramed].delete(unhold);
      connection.close();
    }
  };

  return Server as unknown as ServerConstructor;
}

export const Server: ServerConstructor = /* @__PURE__ */ defineServer();

/** Building a fetch response can throw. Keep it on the exchange's promise. */
function framedReply(chunks: Uint8Array[]): Response {
  const all = unpooledConcat(chunks);
  if (!all.byteLength) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  // One character per byte: the body stays bytes.
  const text = all.toString('latin1');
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

export function connect(...args: unknown[]): ClientSocket {
  const options = connectOptions(args, false);
  return hasIntent(options)
    ? (theirSocket(options, false, args.at(-1)) ?? connectHttp(options, false))
    : Socket.open(options, false, args.at(-1));
}

export const createConnection = connect;

export { Socket };

// A bundler takes a spread for a side effect and would keep all of net and io in the SDK's page entry.
const net = /* @__PURE__ */ (() =>
  defineAddressClasses({
    ...autoSelectFamilyDefaults,
    createServer,
    connect,
    createConnection,
    isIP,
    isIPv4,
    isIPv6,
    Server,
    Socket,
    HttpFramedSocket,
  }))();
export default net;
