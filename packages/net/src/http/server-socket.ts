/**
 * `req.socket` of a served request. A registry exchange is one connection: it opens with the
 * request and closes once the reply is out and the upload here, so Node's per-connection parts
 * (`'connection'`, the idle timeout, `closeAllConnections`) act on it. `server.close()` and the
 * process wait for it only until the program gave the whole answer (ADR-0644).
 */
import {
  Duplex,
  type EventEmitter,
  NotImplementedError,
  deferTick,
  unpooledCopy,
} from '@riftydev/io';
import { asyncContext, runInFrame } from '@riftydev/io/internal';
import { framedReply } from '../net.ts';
import { nodeError } from './client-headers.ts';
import { responseTick, timerDuration } from './client-socket.ts';
import { type IncomingMessage, type IncomingMessageSocket, demand } from './request.ts';
import type { ServerResponse } from './response.ts';
import { WebSocketUpgradeSocket } from './upgrade-socket.ts';

/** How the socket reaches the response it carries (`ServerResponse.tie`). */
export interface ServerExchange {
  readonly req: IncomingMessage;
  /** Aborts once the client left. */
  readonly signal: AbortSignal;
  /** The answer's head went out. */
  sent(): boolean;
  /** The client has the whole body, the program has not ended it. */
  unended(): boolean;
  /** The connection is gone: request aborted, response closed. */
  reset(): void;
  /** Answer in the program's place, if nothing was sent. */
  answer(response: Response): void;
}

/**
 * A reader that took nothing for so long is not coming. Node's kernel takes about 2.6 MB in its
 * place, and the program goes on; here `'drain'` waits for the reader (ADR-0154).
 */
const UNREAD_MS = 2_000;

/** What its server hears of it. */
export interface ServerSocketHooks {
  readonly answered: () => void;
  readonly closed: () => void;
}

export class ServerSocket extends Duplex implements IncomingMessageSocket {
  readonly remoteAddress = '127.0.0.1';
  readonly remoteFamily = 'IPv4';
  readonly remotePort = 0;
  readonly localAddress = '127.0.0.1';
  readonly localPort: number;
  /** Set by the server right after, as in Node. */
  server!: EventEmitter;
  _httpMessage: ServerResponse | null = null;
  /** Unset until `setTimeout`, as in Node. */
  declare timeout?: number;
  readonly #openedAt = performance.now();
  #expired = false;
  readonly #raw: Uint8Array[] = [];
  readonly #hooks: ServerSocketHooks;
  #exchange: ServerExchange | undefined;
  /** Outlives the exchange while its upload still arrives. */
  #req: IncomingMessage | undefined;
  /** The upload is here, read by the program or not. */
  #arrived = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #unread: ReturnType<typeof setTimeout> | undefined;
  /** Stops hearing the client. */
  #unwatch: (() => void) | undefined;
  /** In a `'clientError'` listener. */
  #failing = false;
  /** Its raw reply came in the middle of a response. */
  #broken = false;

  constructor(localPort: number, highWaterMark: number, hooks: ServerSocketHooks) {
    const options = { allowHalfOpen: true, emitClose: false, highWaterMark };
    super(options);
    this.localPort = localPort;
    this.#hooks = hooks;
  }

  override _read(): void {}

  // Before a response starts, bytes are the reply in its place (`'clientError'` handlers); it goes
  // out when the program ends or destroys the socket. After a whole response the client hears none;
  // in the middle of one a `'clientError'` handler's bytes break it, here with the connection.
  override write(...args: unknown[]): boolean {
    this.#assertRaw();
    return Reflect.apply(super.write, this, args);
  }

  override end(...args: unknown[]): this {
    if (args[0] != null && typeof args[0] !== 'function') this.#assertRaw();
    return Reflect.apply(super.end, this, args);
  }

  #assertRaw(): void {
    if (this.#req && !this._httpMessage?.headersSent) return;
    if (!this.#failing)
      throw new NotImplementedError('http.socket.write', 'write to the HTTP message instead');
    this.#broken = true;
  }

  override _write(chunk: Uint8Array, _encoding: string, cb: () => void): void {
    this.#raw.push(unpooledCopy(chunk));
    cb();
  }

  override _final(cb: () => void): void {
    cb();
    // A finished response closes the connection itself, once its bytes are out.
    if (!this._httpMessage?.finished) this.destroy();
  }

  // What the server and the response do with a connection is not on the object the program gets.
  static carry(socket: ServerSocket, exchange: ServerExchange): void {
    socket.#exchange = exchange;
    socket.#req = exchange.req;
    const { signal } = exchange;
    const left = (): void => {
      // It has all it wanted. Node's leaves later than an `end()` that is on its way: that one closes.
      if (socket.#exchange && exchange.unended()) return;
      // A parked upload observes the reset at its next read or reply.
      if (exchange.req[demand] && socket.#exchange && !exchange.sent())
        exchange.req.once('close', () => socket.destroy());
      else socket.destroy();
    };
    socket.#unwatch = () => signal.removeEventListener('abort', left);
    if (signal.aborted) left();
    else signal.addEventListener('abort', left, { once: true });
  }

  /**
   * The program gave the whole answer: neither its reader nor an upload holds the server, which may
   * tell its `'close'` now, in `frame`.
   */
  static answered(socket: ServerSocket, frame: typeof asyncContext.c = null): void {
    runInFrame(frame, socket.#hooks.answered, undefined, []);
  }

  /**
   * The program waits for the reader (`'drain'`), which took so many bytes: one that stays away holds
   * no server. Without `taken` it waits no longer.
   */
  static blocked(socket: ServerSocket, taken?: () => number): void {
    clearTimeout(socket.#unread);
    if (!taken || socket.destroyed) return;
    const before = taken();
    socket.#unread = setTimeout(() => {
      if (taken() > before) ServerSocket.blocked(socket, taken);
      else ServerSocket.answered(socket);
    }, UNREAD_MS);
    socket.#unread.unref?.();
  }

  /** The response is closed: so is the connection, but for the program that reads its upload on. */
  static release(socket: ServerSocket): void {
    socket.#exchange = undefined;
    socket._httpMessage = null;
    if (socket.#arrived || socket.writableEnded) socket.destroy();
    else ServerSocket.answered(socket, asyncContext.c);
  }

  /** The upload is here in full. */
  static arrived(socket: ServerSocket): void {
    socket.#arrived = true;
    if (!socket.#exchange) socket.destroy();
  }

  _destroy(err: Error | null, cb: (err: Error | null) => void): void {
    clearTimeout(this.#timer);
    clearTimeout(this.#unread);
    this.#unwatch?.();
    const exchange = this.#exchange;
    this.#exchange = undefined;
    if (this.#raw.length > 0)
      try {
        exchange?.answer(framedReply(this.#raw));
      } catch {
        // Not HTTP a client can take: it sees the connection end.
      }
    cb(err);
    const closed = (): void => {
      // First: a listener of the program may throw.
      this.#hooks.closed();
      this.emit('close', !!err);
    };
    // `_http_server.js` `socketOnClose`: the exchange hears it before the program's listeners.
    const over = (): void => {
      exchange?.reset();
      deferTick(closed);
    };
    // In no request's async context, whoever ended the connection (Node).
    runInFrame(null, responseTick, undefined, [over]);
  }

  setTimeout(msecs: unknown, callback?: () => void): this {
    this.timeout = timerDuration(msecs, 'msecs');
    if (callback) {
      if (this.timeout === 0) this.removeListener('timeout', callback);
      else this.once('timeout', callback);
    }
    ServerSocket.activity(this);
    return this;
  }

  /** Body bytes moved in either direction: the idle timer starts over. `false`: nobody gets them. */
  static activity(socket: ServerSocket): boolean {
    clearTimeout(socket.#timer);
    if (socket.timeout && !socket.destroyed) {
      socket.#timer = setTimeout(() => socket.emit('timeout'), socket.timeout);
      socket.#timer.unref?.();
    }
    return !socket.destroyed;
  }

  /** `_http_server.js` `socketOnTimeout`: destroyed unless someone listens. */
  static onIdle(socket: ServerSocket): void {
    const req = socket.#req;
    const heard = [
      req && !req.complete && req.emit('timeout', socket),
      socket._httpMessage?.emit('timeout', socket),
      socket.server.emit('timeout', socket),
    ];
    if (!heard.includes(true)) socket.destroy();
  }

  /** `requestTimeout` (`checkConnections` → `socketOnError`): the request has not arrived in full. */
  static expire(socket: ServerSocket, requestTimeout: number): void {
    const req = socket.#req;
    if (socket.#expired || !req || req.complete) return;
    if (performance.now() - socket.#openedAt < requestTimeout) return;
    socket.#expired = true;
    socket.#onError(nodeError(new Error('Request timeout'), 'ERR_HTTP_REQUEST_TIMEOUT'));
  }

  /** `_http_server.js` `connectionListenerInternal`: the server hears its connection's errors. */
  static serve(socket: ServerSocket, server: EventEmitter): void {
    socket.server = server;
    socket.on('error', socket.#onError as never);
    socket.on('timeout', () => ServerSocket.onIdle(socket));
  }

  /** `_http_server.js` `socketOnError` */
  readonly #onError = (err: Error & { code?: string }): void => {
    this.removeListener('error', this.#onError as never);
    if (this.listenerCount('error') === 0) this.on('error', () => {});
    let heard: boolean;
    this.#failing = true;
    try {
      heard = this.server.emit('clientError', err, this);
    } finally {
      this.#failing = false;
    }
    if (heard) return void (this.#broken && this.destroy());
    if (!this.destroyed) {
      const [status, statusText] =
        err.code === 'ERR_HTTP_REQUEST_TIMEOUT' ? [408, 'Request Timeout'] : [400, 'Bad Request'];
      const headers = { connection: 'close' };
      this.#exchange?.answer(new Response(null, { status, statusText, headers }));
    }
    this.destroy(err);
  };

  // The registry has no TCP connection for these to act on, nor one that holds the loop.
  setNoDelay(_enable?: unknown): this {
    return this;
  }
  setKeepAlive(_enable?: unknown, _initialDelay?: unknown): this {
    return this;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
}

/** A connection event with a socket the program made itself: Node parses HTTP off it. */
export function refuseForeignSocket(socket: unknown): void {
  if (socket instanceof ServerSocket || socket instanceof WebSocketUpgradeSocket) return;
  throw new NotImplementedError(
    'http.Server.connection',
    'only connections from the port registry carry HTTP; there is no parser for a supplied socket',
  );
}
