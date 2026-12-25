/**
 * HTTP `Server` over the port registry (`net.Server` binds): each request is one connection
 * with an `IncomingMessage` and a streaming `ServerResponse` for the `'request'` listeners; the
 * answer is a fetch `Response` whose body is the `ReadableStream` they write. Also the WebSocket
 * upgrade halves the client (`client.ts`) opens.
 *
 * Scope: registry realm-local per Worker; sibling loopback uses the per-port
 * preview `BroadcastChannel` (`cross-realm/preview-port.ts`, ADR-0180).
 */

import {
  Buffer,
  NotImplementedError,
  deferTick,
  openHostBroadcastChannel,
  rootStreamTick,
  unpooledFromString,
} from '@riftydev/io';
import { runTurn } from '@riftydev/io/internal';
import { REALM, holdRealm, onRealmDeath } from '../cross-realm/realm-life.ts';
import {
  Server as NetServer,
  type ServerOptions,
  emitConnection,
  inheritServer,
  openConnection,
  portChanged,
  serveRequest,
} from '../net.ts';
import { connectionClosed } from '../registry.ts';
import { channelNameFor, portChannelNameFor, portChannelNameForPort } from '../ws/channel.ts';
import type { WsMessage } from '../ws/in-process.ts';
import { connResetException } from './client-connection.ts';
import { invalidArgType, outOfRange } from './client-headers.ts';
import {
  IncomingMessage,
  type OutgoingMessage,
  ServerResponse,
  kNeedDrain,
  kUniqueHeaders,
  parseUniqueHeadersOption,
} from './node-messages.ts';
import { connectionReset } from './reply.ts';
import { receive, responseAbortedError } from './request.ts';
import { ServerSocket, refuseForeignSocket, socketOnError } from './server-socket.ts';
import {
  HANDSHAKE_REFUSALS,
  type WebSocketBridgeFrame,
  WebSocketClientSocket,
  WebSocketUpgradeSocket,
  createWebSocketAccept,
  createWebSocketKey,
  createWebSocketUpgradeHeaders,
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

function assertCount(value: unknown, name: string): void {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value);
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value);
  if (value < 0 || value > Number.MAX_SAFE_INTEGER)
    throw outOfRange(name, `>= 0 && <= ${Number.MAX_SAFE_INTEGER}`, value);
}

function assertBoolean(value: unknown, name: string): void {
  if (typeof value !== 'boolean') throw invalidArgType(`options.${name}`, 'of type boolean', value);
}

const kMessages = Symbol('messages');
const kConnections = Symbol('connections');
const kChecker = Symbol('connectionsChecker');
const kStopUpgrades = Symbol('stopUpgrades');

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
  };

  // A connection ends with its exchange: none is ever idle.
  proto.closeIdleConnections = function closeIdleConnections() {};

  proto.close = function close(cb) {
    clearInterval(this[kChecker]);
    return NetServer.prototype.close.call(this, cb) as HttpServer;
  };

  proto[portChanged] = function portOpened(open) {
    if (open) this[kStopUpgrades] = serveUpgrades(this, (this._handle as { port: number }).port);
    else this[kStopUpgrades]?.();
  };

  proto[serveRequest] = function serveHttp(request) {
    if (isWebSocketUpgradeRequest(request)) {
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
    const exchange = async (): Promise<Response> => {
      let reply: Promise<Response> | undefined;
      try {
        if (!socket.destroyed) {
          const { IncomingMessage, ServerResponse, uniqueHeaders } = this[kMessages];
          const req = new IncomingMessage(socket);
          incoming = req;
          req.joinDuplicateHeaders = this.joinDuplicateHeaders ?? false;
          receive(req, request, {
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
          res.shouldKeepAlive = !connectionHasToken(request.headers.get('connection'), 'close');
          (res as unknown as Record<symbol, unknown>)[kUniqueHeaders] = uniqueHeaders;
          res.assignSocket(socket);
          // `end()`: Node's kernel takes what the client has not read yet.
          res.on('prefinish', connection.answered);
          // `resOnFinish`: an unread upload is dumped, the socket is the connection's again.
          res.on('finish', () => {
            incoming = undefined;
            if (!req._consuming && !req._readableState.resumeScheduled) req._dump();
            res.detachSocket(socket);
            rootStreamTick(() => {
              if (res._last) socket.destroySoon();
              else ServerSocket.release(socket);
              closed(res);
            });
          });
          reply = ServerSocket.carry(socket, req);
          this.emit('request', req, res);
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

/** `socketOnDrain` */
function drained(msg: OutgoingMessage | null): void {
  const flags = msg as unknown as Record<symbol, boolean> | null;
  if (!msg || !flags || msg.finished || !flags[kNeedDrain] || msg.writableLength !== 0) return;
  flags[kNeedDrain] = false;
  msg.emit('drain');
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
  // Until the peer is gone.
  const sockets = new Map<string, Upgraded>();
  let stopped = false;
  const closeIfDrained = (): void => {
    if (stopped && sockets.size === 0) channel.close();
  };

  channel.addEventListener('message', (event: MessageEvent): void => {
    const frame = event.data as WebSocketBridgeFrame;
    const open = sockets.get(frame.cid);
    if (frame.type === 'open') {
      if (!stopped) accept(frame);
    } else if (!open) return;
    else if (frame.type === 'msg' && frame.data !== undefined)
      WebSocketUpgradeSocket.receive(open.socket, frame.data, frame.opcode);
    else if (frame.type === 'close' && frame.from === 'client')
      peerClosed(open, frame.code ?? 1000, frame.reason ?? '');
  });

  const peerClosed = (open: Upgraded, code: number, reason: string): void => {
    WebSocketUpgradeSocket.receiveClose(open.socket, code, reason);
    // The program may keep its half open: it counts for `close()`, not for the process.
    if (open.socket._readableState.ended) open.gone();
  };

  const accept = (frame: WebSocketBridgeFrame): void => {
    if (server.listenerCount('upgrade') === 0) return;
    if (frame.url === undefined) return;
    const { cid } = frame;
    const refuse = (reason: string): void =>
      channel.postMessage({
        type: 'close',
        cid,
        code: 1006,
        reason,
        from: 'server',
      } satisfies WebSocketBridgeFrame);
    let url: URL;
    try {
      url = new URL(frame.url);
    } catch {
      refuse('invalid websocket url');
      return;
    }
    // Port channel owns remapped guest intent; consumer validates path/protocols (ADR-0189).
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
      return;
    }
    const key = isValidWebSocketKey(frame.key) ? frame.key : createWebSocketKey();
    const protocols = normaliseProtocols(frame.protocols);
    let connection: ReturnType<typeof openConnection>;
    try {
      connection = openConnection(server, port);
    } catch {
      refuse('socket hang up');
      return;
    }
    const socket = new WebSocketUpgradeSocket({
      cid,
      url: frame.url,
      protocols,
      encrypted: url.protocol === 'wss:',
      key,
      sendBridgeFrame: (reply) => {
        if (sockets.has(cid)) channel.postMessage(reply);
      },
    });
    const over = new AbortController();
    const gone = (): void => {
      over.abort();
      sockets.delete(cid);
      connection.release();
      closeIfDrained();
    };
    const upgraded = { socket, gone };
    sockets.set(cid, upgraded);
    if (frame.realm !== undefined)
      onRealmDeath(frame.realm, over.signal, () => peerClosed(upgraded, 1006, ''));
    socket.once('close', () => {
      gone();
      connection.close();
    });
    Object.assign(socket, { server });
    emitConnection(server, socket, () => {
      if (socket.destroyed) return;
      const req = new server[kMessages].IncomingMessage(socket);
      receive(req, {
        method: 'GET',
        url: `http://${url.host}${url.pathname}${url.search}`,
        headers: createWebSocketUpgradeHeaders({
          host: url.host,
          ...(typeof frame.origin === 'string' ? { origin: frame.origin } : {}),
          key,
          protocols,
        }),
        body: null,
        upgrade: true,
      });
      server.emit('upgrade', req, socket, Buffer.alloc(0));
    });
  };

  return () => {
    stopped = true;
    closeIfDrained();
  };
}

export function createServer(
  options?: ServerOptions | RequestListener | null,
  requestListener?: RequestListener,
): HttpServer {
  return new HttpServer(options, requestListener);
}

export function connRefusedError(address: string, port: number): Error {
  return Object.assign(new Error(`connect ECONNREFUSED ${address}:${port}`), {
    code: 'ECONNREFUSED',
    errno: -111,
    syscall: 'connect',
    address,
    port,
  });
}

function normaliseProtocols(protocols: readonly string[] | undefined): readonly string[] {
  if (!protocols) return [];
  return protocols.filter((protocol) => typeof protocol === 'string' && protocol.length > 0);
}

function isWebSocketUpgradeRequest(request: Request): boolean {
  const upgrade = request.headers.get('upgrade');
  if (upgrade?.toLowerCase() !== 'websocket') return false;
  const connection = request.headers.get('connection');
  return connectionHasToken(connection, 'upgrade');
}

export function isWebSocketUpgradeHeaders(headers: Record<string, string>): boolean {
  return (
    headerValue(headers, 'upgrade')?.toLowerCase() === 'websocket' &&
    connectionHasToken(headerValue(headers, 'connection'), 'upgrade')
  );
}

function connectionHasToken(value: string | null | undefined, token: string): boolean {
  return value
    ? value
        .split(',')
        .map((part) => part.trim().toLowerCase())
        .includes(token)
    : false;
}

interface UpgradeOptions {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly onUpgrade: (response: object, socket: WebSocketClientSocket, head: Uint8Array) => void;
  readonly onFailure: (error: Error) => void;
  readonly isAborted: () => boolean;
}

export function openWebSocketClientUpgrade(opts: UpgradeOptions & { readonly port: number }): {
  readonly socket: WebSocketClientSocket;
  readonly cleanup: () => void;
} {
  const wsUrl = toWebSocketUrl(opts.url);
  const cid = `http-ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const key = headerValue(opts.headers, 'sec-websocket-key');
  if (!isValidWebSocketKey(key)) {
    throw new Error('WebSocket client upgrade missing a valid Sec-WebSocket-Key header');
  }
  const protocols = splitHeaderList(headerValue(opts.headers, 'sec-websocket-protocol'));
  const origin = headerValue(opts.headers, 'origin');
  const channels = [...new Set([channelNameFor(wsUrl), portChannelNameFor(wsUrl)])].map((name) =>
    openHostBroadcastChannel(name),
  );
  let activeChannel: BroadcastChannel | null = null;
  let opened = false;
  let closed = false;
  const connectTimer = setTimeout(() => {
    if (opened || opts.isAborted()) return;
    cleanup();
    opts.onFailure(connRefusedError('127.0.0.1', opts.port));
  }, 1000);

  const post = (frame: WebSocketBridgeFrame): void => {
    if (closed) return;
    const targets = activeChannel ? [activeChannel] : channels;
    for (const channel of targets) channel.postMessage(frame);
  };
  const socket = new WebSocketClientSocket({ cid, sendBridgeFrame: post });

  const cleanup = (): void => {
    if (closed) return;
    // Given up before an answer: a server that still ponders the upgrade learns it.
    if (!opened) post({ type: 'close', cid, code: 1006, from: 'client' });
    closed = true;
    clearTimeout(connectTimer);
    for (const channel of channels) {
      channel.removeEventListener('message', onMessage);
      channel.close();
    }
  };

  const closeInactiveChannels = (): void => {
    for (const channel of channels) {
      if (channel === activeChannel) continue;
      channel.removeEventListener('message', onMessage);
      channel.close();
    }
  };

  const onMessage = (event: MessageEvent): void => {
    const frame = event.data as WebSocketBridgeFrame;
    if (!frame || frame.cid !== cid || opts.isAborted()) return;
    if (frame.type === 'open-ack' && !opened) {
      opened = true;
      clearTimeout(connectTimer);
      activeChannel =
        channels.find((channel) => channel === event.currentTarget) ??
        activeChannel ??
        channels[0] ??
        null;
      closeInactiveChannels();
      const responseHeaders: Record<string, string> = {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-accept': createWebSocketAccept(key),
      };
      if (frame.protocol) responseHeaders['sec-websocket-protocol'] = frame.protocol;
      opts.onUpgrade(
        {
          statusCode: 101,
          statusMessage: 'Switching Protocols',
          headers: responseHeaders,
        },
        socket,
        Buffer.alloc(0),
      );
      return;
    }
    if (frame.type === 'msg' && opened && frame.data !== undefined) {
      WebSocketClientSocket.receive(socket, frame.data, frame.opcode);
      return;
    }
    if (frame.type === 'close' && frame.from === 'server') {
      if (!opened) {
        cleanup();
        const reason = frame.reason || 'websocket upgrade rejected';
        // The bridge carries no refusal's status: no error code of Node's fits one.
        opts.onFailure(
          HANDSHAKE_REFUSALS.has(reason) ? new Error(reason) : connResetException(reason),
        );
        return;
      }
      WebSocketClientSocket.receiveClose(socket, frame.code ?? 1000, frame.reason ?? '');
      cleanup();
    }
  };

  for (const channel of channels) channel.addEventListener('message', onMessage);
  void holdRealm().then(() =>
    post({
      type: 'open',
      cid,
      url: wsUrl,
      ...(origin === undefined ? {} : { origin }),
      key,
      protocols,
      realm: REALM,
    }),
  );
  socket.once('close', cleanup);
  return { socket, cleanup };
}

export function openNativeWebSocketClientUpgrade(opts: UpgradeOptions): {
  readonly socket: WebSocketClientSocket;
  readonly cleanup: () => void;
} {
  if (typeof WebSocket === 'undefined') {
    throw new NotImplementedError(
      'net.websocket.native-client',
      'external WebSocket egress requires the browser/worker WebSocket primitive',
    );
  }
  const wsUrl = toWebSocketUrl(opts.url);
  const key = headerValue(opts.headers, 'sec-websocket-key');
  if (!isValidWebSocketKey(key)) {
    throw new Error('WebSocket client upgrade missing a valid Sec-WebSocket-Key header');
  }
  const protocols = splitHeaderList(headerValue(opts.headers, 'sec-websocket-protocol'));
  const cid = `http-native-ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let opened = false;
  let closed = false;
  const native = new WebSocket(wsUrl, [...protocols]);
  native.binaryType = 'arraybuffer';

  const sendNative = (frame: WebSocketBridgeFrame): void => {
    if (closed) return;
    if (frame.type === 'msg') {
      if (frame.opcode === 0x9 || frame.opcode === 0xa) {
        const err = new NotImplementedError(
          'net.websocket.native-client-control-frame',
          'browser WebSocket egress cannot originate ping/pong control frames',
        );
        queueMicrotask(() => socket.destroy(err));
        return;
      }
      if (native.readyState !== WebSocket.OPEN) return;
      if (frame.data !== undefined) native.send(toNativeWebSocketPayload(frame.data));
      return;
    }
    if (frame.type === 'close' && frame.from === 'client') {
      try {
        if (frame.code === undefined || frame.code === 1005 || frame.code === 1006) {
          native.close();
        } else {
          native.close(frame.code, frame.reason ?? '');
        }
      } catch (err) {
        queueMicrotask(() => socket.destroy(err as Error));
      }
    }
  };
  const socket = new WebSocketClientSocket({ cid, sendBridgeFrame: sendNative });

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    native.removeEventListener('open', onOpen);
    native.removeEventListener('message', onMessage);
    native.removeEventListener('close', onClose);
    native.removeEventListener('error', onError);
    if (native.readyState === WebSocket.CONNECTING || native.readyState === WebSocket.OPEN) {
      try {
        native.close();
      } catch {
        /* already closing/closed */
      }
    }
  };

  const onOpen = (): void => {
    if (opts.isAborted()) {
      cleanup();
      return;
    }
    opened = true;
    const responseHeaders: Record<string, string> = {
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-accept': createWebSocketAccept(key),
    };
    if (native.protocol) responseHeaders['sec-websocket-protocol'] = native.protocol;
    opts.onUpgrade(
      {
        statusCode: 101,
        statusMessage: 'Switching Protocols',
        headers: responseHeaders,
      },
      socket,
      Buffer.alloc(0),
    );
  };

  const onMessage = (event: MessageEvent): void => {
    if (opts.isAborted()) return;
    void normaliseNativeWebSocketMessage(event.data).then(
      (data) => WebSocketClientSocket.receive(socket, data),
      (err) => socket.destroy(err as Error),
    );
  };

  const onClose = (event: CloseEvent): void => {
    if (!opened) {
      onError();
      return;
    }
    WebSocketClientSocket.receiveClose(socket, event.code, event.reason);
    cleanup();
  };

  const onError = (): void => {
    const err = new Error('WebSocket connection failed');
    if (!opened) {
      cleanup();
      opts.onFailure(err);
      return;
    }
    socket.destroy(err);
  };

  native.addEventListener('open', onOpen);
  native.addEventListener('message', onMessage);
  native.addEventListener('close', onClose);
  native.addEventListener('error', onError);
  socket.once('close', cleanup);
  return { socket, cleanup };
}

function toNativeWebSocketPayload(data: WsMessage): string | ArrayBuffer {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return data;
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

async function normaliseNativeWebSocketMessage(data: unknown): Promise<WsMessage> {
  if (typeof data === 'string' || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return data as WsMessage;
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return await data.arrayBuffer();
  }
  return String(data);
}

function toWebSocketUrl(url: string): string {
  const parsed = new URL(url);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return parsed.href;
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function splitHeaderList(value: string | undefined): readonly string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function isValidWebSocketKey(key: string | undefined): key is string {
  if (!key) return false;
  try {
    return unpooledFromString(key, 'base64').byteLength === 16;
  } catch {
    return false;
  }
}
