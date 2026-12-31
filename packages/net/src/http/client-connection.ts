/**
 * The connection's teardown, transcribed from Node v24.16.0 `lib/_http_client.js`
 * (line cited beside each function): one socket drives its request and response.
 * The socket is `client-socket.ts` (a transport exchange); what differs from
 * Node's parser is named where it happens.
 */
import {
  type EventEmitter,
  deferTask,
  deferTick,
  finished,
  nodeInternals,
  resistingOnceOptions,
} from '@riftydev/io';
import type { PortHead } from '../port-exchange.ts';
import { invalidArgType } from './client-headers.ts';
import type { ClientRequest } from './client-request.ts';
import {
  type ClientSocket,
  TlsExchange,
  certificateTaken,
  connected,
  loopTask,
  refusesTls,
  responseTick,
  socketClosedBeforeConnectionError,
  systemError,
} from './client-socket.ts';
import { type IncomingMessageFromFetch, joinHeaders } from './request.ts';

/** Node's `kError`: the error the request was destroyed with. */
export const kError = Symbol('kError');
/** The request's agent's `options.timeout` (`_http_client.js:972`). */
export const kAgentTimeout = Symbol('kAgentTimeout');
/**
 * rifty: a request an agent carries — its own target and its transport exchange,
 * which the base `createConnection` hands out (`agent.ts`). A `refusal` is the
 * exchange's connect error: the options Node would connect with that the transport cannot apply.
 */
export interface TransportExchange {
  readonly protocol: string;
  readonly readEnv: (() => Record<string, string | undefined>) | undefined;
  readonly host: string;
  readonly port: number;
  socketError(socket: unknown): Error | undefined;
  mint(
    timeout: number | undefined,
    refusal: Error | undefined,
    tls: boolean,
  ): { socket: ClientSocket; refusal: Error | undefined };
}
export const transportExchange: WeakMap<object, TransportExchange> = /* @__PURE__ */ new WeakMap();

/** Node `ConnResetException`. */
export function connResetException(message: string): Error {
  return Object.assign(new Error(message), { code: 'ECONNRESET' });
}

function requestOf(socket: ClientSocket): ClientRequest {
  return socket._httpMessage as ClientRequest;
}

/** `_http_client.js:539` */
export function socketCloseListener(this: ClientSocket): void {
  const req = requestOf(this);
  const res = req.res;
  req.destroyed = true;
  if (res) {
    // Socket closed before we emitted 'end'.
    if (!res.complete) res.destroy(connResetException('aborted'));
    req._closed = true;
    req.emit('close');
    if (!res.aborted && res.readable && !res._readableState.ended) res.push(null);
  } else {
    if (!this._hadError) {
      // The socket closed before a response: the error is the request's.
      this._hadError = true;
      req.emit('error', connResetException('socket hang up'));
    }
    req._closed = true;
    req.emit('close');
  }
  // That output was never written.
  req.outputData.length = 0;
}

/** `_http_client.js:584` */
export function socketErrorListener(this: ClientSocket, err: unknown): void {
  const req = this._httpMessage as ClientRequest | null;
  if (req) {
    // Errors that fire later must not reach the request twice.
    this._hadError = true;
    req.emit('error', err);
  }
  this.removeListener('end', socketOnEnd);
  this.destroy();
}

/**
 * _http_client.js:665. The handshake owns the slot until the transport hands
 * over the upgraded socket. Only the HTTP exchange leaves the agent.
 */
export function handoffUpgrade(
  req: ClientRequest,
  response: object,
  upgraded: { destroy(): void },
  head: Uint8Array,
): void {
  const socket = req.socket as ClientSocket;
  if (socket.destroyed) {
    upgraded.destroy();
    return;
  }
  // `_http_client.js:665` detaches the socket for the guest; here the guest
  // gets the upgrade's own socket, so this one's idle timer ends with its role.
  socket.setTimeout(0);
  const finish = () => {
    req.destroyed = true;
    req._closed = true;
    req.emit('close');
  };
  certificateTaken(socket);
  // The peer answered 101. Closing an unclaimed upgrade is not a hang-up.
  socket.removeListener('close', socketCloseListener);
  socket.removeListener('error', socketErrorListener);
  socket.removeListener('end', socketOnEnd);
  socket._httpMessage = null;
  if (!req.listenerCount('upgrade')) {
    socket.once('close', finish);
    upgraded.destroy();
    socket.destroy();
    return;
  }
  if (socket instanceof TlsExchange) {
    Object.assign(upgraded, {
      encrypted: true,
      authorized: true,
      authorizationError: null,
      secureConnecting: false,
    });
    refusesTls(upgraded);
  }
  socket.emit('agentRemove');
  socket.idle();
  req.emit('upgrade', response, upgraded, head);
  finish();
}

/** `_http_client.js:608`: the transport's body broke off (`peerEnded`). */
export function socketOnEnd(this: ClientSocket): void {
  const req = requestOf(this);
  if (!req.res && !this._hadError) {
    this._hadError = true;
    req.emit('error', connResetException('socket hang up'));
  }
  this.destroy();
}

/**
 * `_http_client.js:704` (`parserOnIncomingClient`), from the response's head.
 * Fetch surfaces no 1xx (a server of the project: `onInformation`) and no second response; an upgrade is the transport's.
 */
export function parserOnIncomingClient(
  socket: ClientSocket,
  res: IncomingMessageFromFetch,
  shouldKeepAlive: boolean,
): void {
  const req = requestOf(socket);
  certificateTaken(socket);
  // The server must answer keep-alive for the connection to stay.
  if (req.shouldKeepAlive && !shouldKeepAlive) req.shouldKeepAlive = false;
  req.res = res;
  res.req = req;
  // Our listeners first: they guarantee the socket's cleanup.
  res.on('end', responseOnEnd);
  req.on('finish', requestOnFinish);
  socket.on('timeout', responseOnTimeout);
  // No 'response' listener: nobody can read the body, so it is dumped.
  if (req.aborted || !req.emit('response', res)) res._dump();
}

/** `parserOnIncomingClient` too, of a `1xx`: another head follows. */
export function onInformation(
  socket: ClientSocket,
  { status, statusText, headers }: PortHead,
  joinDuplicateHeaders: boolean,
): void {
  if (socket.destroyed) return;
  socket.activity();
  const req = requestOf(socket);
  if (status === 100) req.emit('continue');
  req.emit('information', {
    statusCode: status,
    statusMessage: statusText,
    httpVersion: '1.1',
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    headers: joinHeaders(headers, joinDuplicateHeaders),
    rawHeaders: [...headers].flat(),
  });
}

/**
 * `_http_client.js:681` (`socketOnData`, the message complete): the parser
 * leaves the socket. A connection not kept alive is the server's to close: its
 * FIN is a later read than the body (`net.Socket` then ends and closes).
 */
export function responseComplete(socket: ClientSocket, ended: boolean): void {
  socket.removeListener('end', socketOnEnd);
  if (ended || !requestOf(socket).shouldKeepAlive) loopTask(() => socket.peerEnded());
}

/** `_http_client.js:813` */
function responseKeepAlive(req: ClientRequest): void {
  const socket = req.socket as ClientSocket;
  if (req.timeoutCb) {
    socket.setTimeout(0, req.timeoutCb);
    req.timeoutCb = null;
  }
  socket.removeListener('close', socketCloseListener);
  socket.removeListener('error', socketErrorListener);
  socket.removeListener('end', socketOnEnd);
  // Free the socket after the user's 'end' handlers ran.
  responseTick(() => emitFreeNT(req));
  req.destroyed = true;
  // Detach the socket: destroying the response must not destroy a freed socket.
  if (req.res) req.res.socket = null;
}

/** `_http_client.js:844` */
function responseOnEnd(this: IncomingMessageFromFetch): void {
  const req = this.req as ClientRequest;
  const socket = req.socket as ClientSocket;
  if (req.timeoutCb) socket.removeListener('timeout', emitRequestTimeout);
  socket.removeListener('timeout', responseOnTimeout);
  req._ended = true;
  if (!req.shouldKeepAlive) {
    if (socket.writable) socket.destroySoon();
  } else if (req.writableFinished && !this.aborted) {
    responseKeepAlive(req);
  }
}

/** `_http_client.js:878` */
function responseOnTimeout(this: ClientSocket): void {
  const req = this._httpMessage as ClientRequest | null;
  req?.res?.emit('timeout');
}

/** `_http_client.js:888`: the response ended before the request finished writing. */
function requestOnFinish(this: ClientRequest): void {
  if (this.shouldKeepAlive && this._ended && !this.destroyed) responseKeepAlive(this);
}

function free(socket: ClientSocket): void {
  socket.idle(); // an agent need not listen: `'agentRemove'`
  socket.emit('free');
}

/** `_http_client.js:899`. The agent's `'free'` handler: the socket leaves the request. */
function emitFreeNT(req: ClientRequest): void {
  req._closed = true;
  req.emit('close');
  const socket = req.socket;
  if (socket) {
    free(socket);
    // Pooled by the transport: no timer of this request stays on it.
    socket._httpMessage = null;
    socket.setTimeout(0);
  }
}

/** `_http_client.js:907` */
function tickOnSocket(req: ClientRequest, socket: ClientSocket): void {
  req.socket = socket;
  socket._httpMessage = req;
  socket.carries();
  socket.on('end', socketOnEnd);
  socket.on('close', socketCloseListener);
  if (req.timeout !== undefined || req[kAgentTimeout]) listenSocketTimeout(req);
  req.emit('socket', socket);
}

/** `_http_client.js:945` */
export function emitRequestTimeout(this: ClientSocket): void {
  const req = this._httpMessage;
  if (req) req.emit('timeout');
}

/** `_http_client.js:952` */
export function listenSocketTimeout(req: ClientRequest): void {
  if (req.timeoutCb) return;
  // Kept so it is cleaned up when the request ends.
  req.timeoutCb = emitRequestTimeout;
  if (req.socket) req.socket.once('timeout', emitRequestTimeout);
  else req.on('socket', (socket) => (socket as ClientSocket).once('timeout', emitRequestTimeout));
}

/** `_http_client.js:968` (`onSocket`): the socket is the request's from construction. */
export function onSocket(req: ClientRequest, socket: ClientSocket, err?: Error): void {
  if (!err) {
    socket._httpMessage = req;
    socket.on('error', socketErrorListener);
  }
  (socket.tick ?? responseTick)(() => onSocketNT(req, socket, err));
}

/** `_http_client.js:981` */
function onSocketNT(req: ClientRequest, socket: ClientSocket, failure?: Error): void {
  if (!req.destroyed && !failure) {
    tickOnSocket(req, socket);
    req._flush();
    return;
  }
  req.destroyed = true;
  const destroy = (error: Error | null | undefined): void => {
    let err = error;
    if (!req.aborted && !err) err = connResetException('socket hang up');
    if (err && !socket._hadError) req.emit('error', err);
    req._closed = true;
    req.emit('close');
  };
  if (failure && !socket.destroyed) {
    // finished(socket.destroy(err)): the socket's existing listener gets first delivery.
    socket.once('error', () => destroy(failure));
    socket.destroy(failure);
    return;
  }
  if (!socket.destroyed && req.agent) {
    free(socket);
    // A pending direct connect can still fail after cancellation. Keep its
    // error listener until the handle settles, detached from the closed request.
    const detach = () => socket.removeListener('error', socketErrorListener);
    if (socket.connecting) {
      socket.once('connect', detach);
      socket.once('close', detach);
    } else detach();
    socket._httpMessage = null;
    socket.setTimeout(0);
    destroy(req[kError]);
    return;
  }
  socket.destroy(failure ?? req[kError]);
  socket.finished((er) => destroy(er ?? failure ?? req[kError]));
}

/** `_http_client.js:981` for a request that got an error in place of an exchange. */
export function failWithoutExchange(req: ClientRequest, socket: unknown, err: unknown): void {
  deferTick(() => {
    req.destroyed = true;
    const close = (reason?: Error): void => {
      req.emit('error', reason ?? err);
      req._closed = true;
      req.emit('close');
    };
    if (socket) {
      const stream = socket as EventEmitter & { destroy(error: unknown): EventEmitter };
      finished(stream.destroy(err), close);
    } else close();
  });
}

type WriteCallback = (err?: Error) => void;

/** The write completions of a request's socket: held while it connects. */
export class SocketWrites {
  #held: WriteCallback[] | null = [];
  #socket: ClientSocket | null = null;

  get held(): number {
    return this.#held?.length ?? 0;
  }

  add(callback: WriteCallback): void {
    // With nothing waiting, what a `'connect'` listener writes is its caller's own.
    if (this.#socket && !this.held && connected.has(this.#socket)) this.#held = null;
    if (this.#held) this.#held.push(callback);
    else deferTask(callback);
  }

  /**
   * `net.js` `_writeGeneric` while connecting: the writes go out at `'connect'`
   * (an I/O completion, after every tick queued now), or fail at a `'close'`
   * before it, after the request's own `'close'` handling; ahead of it once the
   * handshake was over: that connection stood.
   */
  connect(socket: ClientSocket): void {
    if (this.#socket) return;
    this.#socket = socket;
    const take = (): WriteCallback[] => {
      const writes = this.#held ?? [];
      this.#held = null;
      return writes;
    };
    const lost = (): void => {
      if (!(socket instanceof TlsExchange) || socket.secureConnecting) return;
      for (const callback of take()) callback(systemError('write', 'EBADF', -9));
    };
    const onClose = (): void => {
      for (const callback of take()) callback(socketClosedBeforeConnectionError());
    };
    socket.prependOnceListener('close', lost);
    socket.once('close', onClose);
    const go = (): void =>
      loopTask(() => {
        connected.delete(socket);
        if (socket.destroyed) return;
        socket.off('close', lost);
        socket.off('close', onClose);
        for (const callback of take()) callback();
      });
    if (socket.sought) void socket.sought.then(go);
    else go();
  }
}

function abortError(cause: unknown): Error {
  const { AbortError } = nodeInternals('internal/errors') as {
    AbortError: new (message: undefined, options: { cause: unknown }) => Error;
  };
  return new AbortError(undefined, { cause });
}

/**
 * Node `addAbortSignal`: an abort destroys the request. Its `finished()` listens for `'error'` (so an
 * error is never uncaught) and drops the abort listener then or at `'close'`.
 */
export function listenSignal(req: ClientRequest, signal: unknown): void {
  if (signal === null || typeof signal !== 'object' || !('aborted' in signal)) {
    throw invalidArgType('signal', 'an instance of AbortSignal', signal);
  }
  const s = signal as AbortSignal;
  const onAbort = (): void => {
    req.destroy(abortError(s.reason));
  };
  if (s.aborted) return void onAbort();
  s.addEventListener('abort', onAbort, resistingOnceOptions());
  const drop = (): void => s.removeEventListener('abort', onAbort);
  req.on('error', drop);
  req.on('close', drop);
}
