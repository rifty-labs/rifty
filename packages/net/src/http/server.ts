/**
 * HTTP `Server` over the port registry (`net.Server` binds): each request is one connection
 * with an `IncomingMessage` and a streaming `ServerResponse` for the `'request'` listeners; the
 * answer's body is the `ReadableStream` they write. Also the server's
 * end of a WebSocket upgrade (the client's: `client-upgrade.ts`).
 *
 * Scope: registry realm-local per Worker; sibling loopback uses the per-port
 * preview `BroadcastChannel` (`cross-realm/preview-port.ts`, ADR-0180).
 */

import {
  Buffer,
  NotImplementedError,
  callProgram,
  deferTask,
  deferTick,
  openHostBroadcastChannel,
  rootStreamTick,
} from '@riftydev/io';
import { runTurn } from '@riftydev/io/internal';
import { AbortController, Response } from '@riftydev/io/internal/web-classes';
import { REALM, holdChannel, holdRealm, onRealmDeath } from '../cross-realm/realm-life.ts';
import {
  Server as NetServer,
  type ServerOptions,
  acceptBytes,
  emitConnection,
  inheritServer,
  openConnection,
  portChanged,
  serveRequest,
} from '../net.ts';
import { type PortAnswer, type PortRequest, headerIn } from '../port-exchange.ts';
import {
  type PortRegistration,
  connectionClosed,
  keptConnections,
  registrations,
  servedRequests,
} from '../port-registrations.ts';
import { portChannelNameForPort } from '../ws/channel.ts';
import {
  assertBoolean,
  assertCount,
  invalidArgType,
  outOfRange,
  parseError,
} from './client-headers.ts';
import { connectionHasToken, isValidWebSocketKey } from './client-upgrade.ts';
import { hasBody } from './held-writes.ts';
import { maxHeaderSize, requestLineError } from './methods.ts';
import {
  IncomingMessage,
  type OutgoingMessage,
  ServerResponse,
  kNeedDrain,
  kUniqueHeaders,
  lateChannel,
  parseUniqueHeadersOption,
} from './node-messages.ts';
import { connectionReset } from './reply.ts';
import { receive, responseAbortedError } from './request.ts';
import { ServerSocket, refuseForeignSocket, socketOnError } from './server-socket.ts';
import {
  type WebSocketBridgeFrame,
  WebSocketUpgradeSocket,
  createWebSocketKey,
  createWebSocketUpgradeHeaders,
  headerOf,
  headerOverflow,
  headerOverflowError,
} from './upgrade-socket.ts';

export type RequestListener = (
  req: IncomingMessage & { readonly [K in 'socket' | 'connection']: ServerSocket },
  res: ServerResponse & { readonly [K in 'socket' | 'connection']: ServerSocket | null },
) => void;

/** `http.createServer` options with their Node validation; the server keeps each under its name. */
const OPTIONS: readonly (readonly [name: string, check: (value: unknown, name: string) => void])[] =
  [
    ['maxHeaderSize', assertCount],
    ['optimizeEmptyRequests', assertBoolean],
    ['insecureHTTPParser', assertBoolean],
    ['requestTimeout', assertCount],
    ['headersTimeout', assertCount],
    ['keepAliveTimeout', assertCount],
    ['keepAliveTimeoutBuffer', assertCount],
    ['connectionsCheckingInterval', assertCount],
    ['requireHostHeader', assertBoolean],
    ['joinDuplicateHeaders', assertBoolean],
    ['rejectNonStandardBodyWrites', assertBoolean],
  ];

const kMessages = Symbol('messages');
const kConnections = Symbol('connections');
const kChecker = Symbol('connectionsChecker');
const kStopUpgrades = Symbol('stopUpgrades');
const kRegistration = Symbol('registration');

/** Node's `http.Server`. What each timeout and option does here: `docs/public/compat/http.md`. */
export interface HttpServer extends NetServer {
  timeout: number;
  requestTimeout: number;
  headersTimeout: number;
  keepAliveTimeout: number;
  keepAliveTimeoutBuffer: number;
  connectionsCheckingInterval: number;
  requireHostHeader: boolean;
  rejectNonStandardBodyWrites: boolean;
  maxHeaderSize: number | undefined;
  insecureHTTPParser: boolean | undefined;
  joinDuplicateHeaders: boolean | undefined;
  maxHeadersCount: number | null;
  maxRequestsPerSocket: number;
  httpAllowHalfOpen: boolean;
  setTimeout(msecs: number, callback?: (socket: ServerSocket) => void): this;
  closeAllConnections(): void;
  closeIdleConnections(): void;
  [kMessages]: {
    readonly IncomingMessage: typeof IncomingMessage;
    readonly ServerResponse: typeof ServerResponse;
    readonly uniqueHeaders: object | null;
  };
  [kConnections]: Set<ServerSocket>;
  [kChecker]?: ReturnType<typeof setInterval> | undefined;
  [kStopUpgrades]?: () => void;
  /** Of its last `listen()`. */
  [kRegistration]?: PortRegistration | undefined;
}

export interface HttpServerConstructor {
  new (options?: ServerOptions | RequestListener | null, listener?: RequestListener): HttpServer;
  (options?: ServerOptions | RequestListener | null, listener?: RequestListener): HttpServer;
  readonly prototype: HttpServer;
}

/** `_http_server.js` `storeHTTPOptions` */
function storeHttpOptions(server: HttpServer, options: ServerOptions): void {
  for (const [name, check] of OPTIONS) if (options[name] !== undefined) check(options[name], name);
  const { shouldUpgradeCallback, uniqueHeaders } = options;
  if (shouldUpgradeCallback !== undefined && typeof shouldUpgradeCallback !== 'function')
    throw invalidArgType(
      'options.shouldUpgradeCallback',
      'of type function',
      shouldUpgradeCallback,
    );
  // Each changes what a program sees, and is not delivered.
  for (const name of ['optimizeEmptyRequests', 'shouldUpgradeCallback']) {
    if (options[name]) throw new NotImplementedError(`http.createServer.options.${name}`);
  }
  const set = options as Partial<HttpServer>;
  server.maxHeaderSize = set.maxHeaderSize;
  server.insecureHTTPParser = set.insecureHTTPParser;
  server.requestTimeout = set.requestTimeout ?? 300_000;
  server.headersTimeout = set.headersTimeout ?? Math.min(60_000, server.requestTimeout);
  if (
    server.requestTimeout > 0 &&
    server.headersTimeout > 0 &&
    server.headersTimeout > server.requestTimeout
  )
    throw outOfRange('headersTimeout', '<= requestTimeout', server.headersTimeout);
  server.keepAliveTimeout = set.keepAliveTimeout ?? 5_000;
  server.keepAliveTimeoutBuffer = set.keepAliveTimeoutBuffer ?? 1_000;
  server.connectionsCheckingInterval = set.connectionsCheckingInterval ?? 30_000;
  server.requireHostHeader = set.requireHostHeader ?? true;
  server.joinDuplicateHeaders = set.joinDuplicateHeaders;
  server.rejectNonStandardBodyWrites = set.rejectNonStandardBodyWrites ?? false;
  server[kMessages] = {
    IncomingMessage: (options.IncomingMessage as typeof IncomingMessage) || IncomingMessage,
    ServerResponse: (options.ServerResponse as typeof ServerResponse) || ServerResponse,
    uniqueHeaders: parseUniqueHeadersOption(uniqueHeaders),
  };
}

/** `_http_server.js` `setupConnectionsTracking`: a request that stalls is answered 408. */
function checkConnections(this: HttpServer): void {
  clearInterval(this[kChecker]);
  const checker = setInterval(() => {
    if (this.requestTimeout === 0) return;
    // `ConnectionsList::Expired` swaps the two when the headers' is the longer one.
    const limit = Math.max(this.requestTimeout, this.headersTimeout);
    for (const socket of this[kConnections]) ServerSocket.expire(socket, limit);
  }, this.connectionsCheckingInterval);
  checker.unref?.();
  this[kChecker] = checker;
}

/** `_http_server.js:560`, a constructor function: `http.Server(app)` runs as in Node. */
function defineHttpServer(): HttpServerConstructor {
  const requestStart = lateChannel('http.server.request.start');
  const responseFinish = lateChannel('http.server.response.finish');
  function Server(
    this: HttpServer,
    options?: ServerOptions | RequestListener | null,
    requestListener?: RequestListener,
  ): HttpServer | undefined {
    if (!(this instanceof Server))
      return new (Server as unknown as HttpServerConstructor)(options, requestListener);
    const listener = typeof options === 'function' ? options : requestListener;
    if (typeof options !== 'object' && typeof options !== 'function' && options !== undefined)
      throw invalidArgType('options', 'of type object', options);
    const opts: ServerOptions = typeof options === 'function' ? {} : (options ?? {});
    storeHttpOptions(this, opts);
    const { noDelay = true, keepAlive, keepAliveInitialDelay, highWaterMark } = opts;
    NetServer.call(this as never, {
      allowHalfOpen: true,
      noDelay,
      keepAlive,
      keepAliveInitialDelay,
      highWaterMark,
    });
    if (listener) this.on('request', listener as never);
    this.on('connection', refuseForeignSocket);
    this.on('listening', checkConnections as never);
    this.httpAllowHalfOpen = false;
    this.timeout = 0;
    this.maxHeadersCount = null;
    this.maxRequestsPerSocket = 0;
    this[kConnections] = new Set();
    return undefined;
  }
  inheritServer(Server, NetServer);
  const proto = Server.prototype as HttpServer;

  proto.setTimeout = function setTimeout(msecs, callback) {
    this.timeout = msecs;
    if (callback) this.on('timeout', callback as never);
    return this;
  };

  proto.closeAllConnections = function closeAllConnections() {
    for (const socket of this[kConnections]) socket.destroy();
    endKept(this, true);
  };

  proto.closeIdleConnections = function closeIdleConnections() {
    endKept(this, false);
  };

  proto.close = function close(cb) {
    this.closeIdleConnections();
    clearInterval(this[kChecker]);
    return NetServer.prototype.close.call(this, cb) as HttpServer;
  };

  proto[portChanged] = function portOpened(open) {
    if (open) {
      const { port } = this._handle as { port: number };
      this[kRegistration] = registrations.get(port);
      this[kStopUpgrades] = serveUpgrades(this, port);
    } else this[kStopUpgrades]?.();
  };

  // It answers requests: a client's bytes come as those.
  proto[acceptBytes] = undefined;

  proto[serveRequest] = function serveHttp(request) {
    if (this.listenerCount('upgrade') > 0 && isWebSocketUpgradeRequest(request)) {
      return new Response('WebSocket upgrade requires the rifty WebSocket bridge transport', {
        status: 400,
        statusText: 'Bad Request',
        headers: { 'content-type': 'text/plain' },
      });
    }
    const port = this._handle?.port ?? 0;
    const connection = openConnection(this, port);
    let ended = (): void => {};
    connectionClosed.set(
      request,
      new Promise((resolve) => {
        ended = resolve;
      }),
    );
    const socket = new ServerSocket(port, request, connection.answered, this.highWaterMark);
    const answered = (): boolean => socket._httpMessage?.finished !== false;
    servedRequests.set(request, {
      ended: answered,
      // `socketOnEnd`: its socket ends too, with the response cut where it is.
      clientEnded: () => {
        if (!answered() && !(this as { httpAllowHalfOpen?: unknown }).httpAllowHalfOpen)
          socket.destroy();
      },
      keepMs: () => this.keepAliveTimeout && this.keepAliveTimeout + this.keepAliveTimeoutBuffer,
    });
    // Strong: an open connection keeps even a listener-only handler's exchange alive in Node.
    this[kConnections].add(socket);
    // `_http_server.js` `connectionListenerInternal`: these hear the socket before the program.
    let incoming: IncomingMessage | undefined;
    socket.server = this;
    if (this.timeout) socket.setTimeout(this.timeout);
    socket.on('timeout', () => ServerSocket.onIdle(socket));
    socket.on('error', socketOnError);
    socket.on('close', () => {
      this[kConnections].delete(socket);
      connection.close();
      ended();
      incoming?.destroy(responseAbortedError());
    });
    socket.on('drain', () => drained(socket._httpMessage));
    const { target } = request;
    const malformed = target === undefined ? undefined : requestLineError(request.method, target);
    const exchange = async (): Promise<PortAnswer> => {
      let reply: Promise<PortAnswer> | undefined;
      try {
        if (malformed) {
          reply = ServerSocket.carry(socket);
          socketOnError.call(socket, malformed);
        } else if (!socket.destroyed) {
          const { IncomingMessage, ServerResponse, uniqueHeaders } = this[kMessages];
          const req = new IncomingMessage(socket);
          incoming = req;
          req.joinDuplicateHeaders = this.joinDuplicateHeaders ?? false;
          const arriving =
            target === undefined ? request : { ...request, body: bodyOf(request, socket) };
          receive(req, arriving, {
            arrived: () => ServerSocket.activity(socket),
            complete: () => ServerSocket.arrived(socket),
          });
          const res = new ServerResponse(req, {
            highWaterMark: socket.writableHighWaterMark,
            rejectNonStandardBodyWrites: this.rejectNonStandardBodyWrites,
          });
          res._keepAliveTimeout = this.keepAliveTimeout;
          res._maxRequestsPerSocket = this.maxRequestsPerSocket;
          res.maxRequestsOnConnectionReached = this.maxRequestsPerSocket === 1;
          res.shouldKeepAlive = !connectionHasToken(
            headerIn(request.headers, 'connection'),
            'close',
          );
          (res as unknown as Record<symbol, unknown>)[kUniqueHeaders] = uniqueHeaders;
          if (requestStart.hasSubscribers)
            requestStart.publish({ request: req, response: res, socket, server: this });
          res.assignSocket(socket);
          // `end()`: Node's kernel takes what the client has not read yet.
          res.on('prefinish', connection.answered);
          // `resOnFinish`: an unread upload is dumped, the socket is the connection's again.
          res.on('finish', () => {
            if (responseFinish.hasSubscribers)
              responseFinish.publish({ request: req, response: res, socket, server: this });
            incoming = undefined;
            if (!req._consuming && !req._readableState.resumeScheduled) req._dump();
            res.detachSocket(socket);
            rootStreamTick(() => {
              if (res._last) socket.destroySoon();
              else {
                const { keepAliveTimeout, keepAliveTimeoutBuffer } = this;
                ServerSocket.release(
                  socket,
                  keepAliveTimeout && keepAliveTimeout + keepAliveTimeoutBuffer,
                );
              }
              closed(res);
            });
          });
          reply = ServerSocket.carry(socket, req);
          callProgram(() =>
            target === undefined ? this.emit('request', req, res) : emitRequest(this, req, res),
          );
        }
      } catch (err) {
        // Node's parser callback: the program's `uncaughtException`, a tied exchange stays open.
        deferTick(() => {
          throw err;
        });
      }
      if (reply) return reply;
      socket.destroy();
      throw connectionReset();
    };
    return new Promise((resolve) => emitConnection(this, socket, () => resolve(runTurn(exchange))));
  };

  return Server as unknown as HttpServerConstructor;
}

/** A connection ends with its exchange here: idle ones are a client socket's. */
function endKept(server: HttpServer, all: boolean): void {
  const own = server[kRegistration];
  for (const { server, end } of [...keptConnections]) if (server === own) end(all);
}

/** `socketOnDrain` */
function drained(msg: OutgoingMessage | null): void {
  const flags = msg as unknown as Record<symbol, boolean> | null;
  if (!msg || !flags || msg.finished || !flags[kNeedDrain] || msg.writableLength !== 0) return;
  flags[kNeedDrain] = false;
  msg.emit('drain');
}

/** `_http_server.js` `parserOnIncoming`, once there is a response. */
function emitRequest(server: HttpServer, req: IncomingMessage, res: ServerResponse): void {
  const { expect, host } = req.headers;
  const refuse = (status: number, headers?: readonly string[]): void => {
    res.writeHead(status, headers);
    res.end();
  };
  if (server.requireHostHeader && host === undefined) refuse(400, ['Connection', 'close']);
  else if (expect === undefined) server.emit('request', req, res);
  else if (/(?:^|\W)100-continue(?:$|\W)/i.test(String(expect))) {
    res._expect_continue = true;
    if (server.emit('checkContinue', req, res)) return;
    res.writeContinue();
    server.emit('request', req, res);
  } else if (!server.emit('checkExpectation', req, res)) refuse(417);
}

/** Of a program's request. Bytes its head tells nothing of are to Node's parser another one, and a broken one. */
function bodyOf({ body, headers }: PortRequest, socket: ServerSocket): PortRequest['body'] {
  if (!body || hasBody([...headers], 'GET')) return body;
  const reader = body.getReader();
  const broken = connectionHasToken(headerIn(headers, 'connection'), 'close')
    ? parseError('Data after `Connection: close`', 'HPE_CLOSED_CONNECTION')
    : parseError('Invalid method encountered', 'HPE_INVALID_METHOD');
  return new ReadableStream({
    async pull(controller) {
      const { done } = await reader.read();
      if (done) return controller.close();
      deferTask(() => socketOnError.call(socket, broken));
      // Neither a byte nor the end: the socket's close ends the request.
      return new Promise(() => {});
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

/** `emitCloseNT` */
function closed(res: OutgoingMessage): void {
  if (res._closed) return;
  res.destroyed = res._closed = true;
  res.emit('close');
}

export const HttpServer: HttpServerConstructor = /* @__PURE__ */ defineHttpServer();

interface Upgraded {
  readonly socket: WebSocketUpgradeSocket;
  readonly gone: () => void;
}

/**
 * WebSocket opens for the server's port, over the per-port BroadcastChannel (ADR-0189). The
 * returned stop refuses new ones; an upgraded socket is the program's and outlives `close()`.
 */
function serveUpgrades(server: HttpServer, port: number): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const channel = openHostBroadcastChannel(portChannelNameForPort(port));
  const release = holdChannel(channel.name);
  // Until the peer is gone.
  const sockets = new Map<string, Upgraded>();
  let stopped = false;
  const closeIfDrained = (): void => {
    if (stopped && sockets.size === 0) channel.close();
  };

  // This realm's lock is held before its first answer: a client watches it from `accept` on.
  let named = false;
  const ready = holdRealm().then(() => {
    named = true;
  });
  channel.addEventListener('message', ({ data }: MessageEvent): void => {
    if (named) receiveFrame(data);
    else void ready.then(() => deferTick(() => receiveFrame(data)));
  });

  const receiveFrame = (frame: WebSocketBridgeFrame): void => {
    const open = sockets.get(frame.cid);
    if (frame.type === 'open') {
      if (!stopped && !open) accept(frame);
    } else if (frame.type === 'probe') {
      // Its `open` came first: nothing here serves it.
      if (!stopped && !open) refuse(frame.cid, 'socket hang up');
    } else if (!open) return;
    else if (frame.type === 'msg' && frame.data !== undefined)
      WebSocketUpgradeSocket.receive(open.socket, frame.data, frame.opcode);
    else if (frame.type === 'close' && frame.from === 'client')
      peerClosed(open, frame.code ?? 1000, frame.reason ?? '');
  };

  const refuse = (cid: string, reason: string): void =>
    channel.postMessage({
      type: 'close',
      cid,
      code: 1006,
      reason,
      from: 'server',
    } satisfies WebSocketBridgeFrame);

  const peerClosed = (open: Upgraded, code: number, reason: string): void => {
    WebSocketUpgradeSocket.receiveClose(open.socket, code, reason);
    // The program may keep its half open: it counts for `close()`, not for the process.
    if (open.socket._readableState.ended) open.gone();
  };

  const accept = (frame: WebSocketBridgeFrame): void => {
    const { cid } = frame;
    const own = frame.headers ?? [];
    const sent = headerOf(own, 'sec-websocket-key');
    if (server.listenerCount('upgrade') === 0) {
      // A page has no other way to ask: it hears nobody at its `probe`.
      if (sent) channel.postMessage({ type: 'plain', cid } satisfies WebSocketBridgeFrame);
      return;
    }
    if (frame.url === undefined) return;
    let url: URL;
    try {
      url = new URL(frame.url);
    } catch {
      refuse(cid, 'invalid websocket url');
      return;
    }
    // Port channel owns remapped guest intent; consumer validates path/protocols (ADR-0189).
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
      return;
    }
    const key = isValidWebSocketKey(sent) ? sent : createWebSocketKey();
    const protocols = normaliseProtocols(frame.protocols);
    const target = url.pathname + url.search;
    const rawHeaders =
      key === sent ? own : createWebSocketUpgradeHeaders({ host: url.host, own, key, protocols });
    let connection: ReturnType<typeof openConnection>;
    try {
      connection = openConnection(server, port);
    } catch {
      refuse(cid, 'socket hang up');
      return;
    }
    const socket = new WebSocketUpgradeSocket({
      cid,
      url: frame.url,
      protocols,
      encrypted: url.protocol === 'wss:',
      key,
      handle: connection.handle,
      sendBridgeFrame: (reply) => {
        if (sockets.has(cid)) channel.postMessage(reply);
      },
    });
    const over = new AbortController();
    const gone = (): void => {
      over.abort();
      sockets.delete(cid);
      connection.handle.end();
      closeIfDrained();
    };
    const upgraded = { socket, gone };
    sockets.set(cid, upgraded);
    if (frame.realm !== undefined)
      onRealmDeath(frame.realm, over.signal, () => peerClosed(upgraded, 1006, ''));
    // Before the program has the socket: it may end the process in the same task.
    channel.postMessage({ type: 'accept', cid, realm: REALM } satisfies WebSocketBridgeFrame);
    socket.once('close', () => {
      gone();
      connection.close();
    });
    const owned = Object.assign(socket, { server });
    emitConnection(server, socket, () => {
      if (socket.destroyed) return;
      if (headerOverflow(target, rawHeaders, server.maxHeaderSize || maxHeaderSize)) {
        socketOnError.call(owned, headerOverflowError());
        return;
      }
      const req = new server[kMessages].IncomingMessage(socket);
      req.joinDuplicateHeaders = server.joinDuplicateHeaders ?? false;
      receive(req, {
        method: frame.method ?? 'GET',
        url: `http://${url.host}${target}`,
        rawHeaders,
        body: null,
        upgrade: true,
      });
      req.complete = true;
      // Its last listener left at 'connection'.
      if (!server.emit('upgrade', req, socket, Buffer.alloc(0))) socket.destroy();
    });
  };

  return () => {
    stopped = true;
    release();
    closeIfDrained();
  };
}

export function createServer(
  options?: ServerOptions | RequestListener | null,
  requestListener?: RequestListener,
): HttpServer {
  return new HttpServer(options, requestListener);
}

function normaliseProtocols(protocols: readonly string[] | undefined): readonly string[] {
  if (!protocols) return [];
  return protocols.filter((protocol) => typeof protocol === 'string' && protocol.length > 0);
}

function isWebSocketUpgradeRequest({ headers }: PortRequest): boolean {
  const upgrade = headerIn(headers, 'upgrade');
  if (upgrade?.toLowerCase() !== 'websocket') return false;
  const connection = headerIn(headers, 'connection');
  return connectionHasToken(connection, 'upgrade');
}
