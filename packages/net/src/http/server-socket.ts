/**
 * `req.socket` of a served request. A registry exchange is one connection: it opens with the
 * request and closes once the reply is out and the upload read, so Node's per-connection parts
 * (`'connection'`, the idle timeout, `closeAllConnections`, `server.close()` waiting) act on it.
 */
import { type EventEmitter, NotImplementedError, deferTick } from '@riftydev/io';
import { nodeError } from './client-headers.ts';
import { HttpSocketStream, responseTick, timerDuration } from './client-socket.ts';
import type { IncomingMessage, IncomingMessageSocket } from './request.ts';
import type { ServerResponse } from './response.ts';

/** How the socket reaches the response it carries (`ServerResponse[bindRequest]`). */
export interface ServerExchange {
  readonly req: IncomingMessage;
  /** The peer is gone: request aborted, response closed. */
  reset(): void;
  /** Answer in the program's place, if nothing was sent. */
  answer(response: Response): void;
}

export class ServerSocket extends HttpSocketStream implements IncomingMessageSocket {
  readonly remoteAddress = '127.0.0.1';
  readonly remoteFamily = 'IPv4';
  readonly remotePort = 0;
  readonly localAddress = '127.0.0.1';
  readonly localPort: number;
  /** Set by the server right after, as in Node. */
  server!: EventEmitter;
  _httpMessage: ServerResponse | null = null;
  timeout = 0;
  readonly #openedAt = performance.now();
  readonly #closed: (socket: ServerSocket) => void;
  #exchange: ServerExchange | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(localPort: number, closed: (socket: ServerSocket) => void) {
    const options = { allowHalfOpen: true, emitClose: false };
    super(options);
    this.localPort = localPort;
    this.#closed = closed;
  }

  carry(exchange: ServerExchange): void {
    this.#exchange = exchange;
  }

  /** The response is closed. An upload still arriving keeps the connection, as Node's keep-alive. */
  release(): void {
    const req = this.#exchange?.req;
    this.#exchange = undefined;
    this._httpMessage = null;
    if (req && !req.complete && !req.destroyed) req.once('close', () => this.destroy());
    else this.destroy();
  }

  _destroy(err: Error | null, cb: (err: Error | null) => void): void {
    clearTimeout(this.#timer);
    const exchange = this.#exchange;
    this.#exchange = undefined;
    cb(err);
    const closed = (): void => {
      this.emit('close', !!err);
      this.#closed(this);
    };
    // `_http_server.js` `socketOnClose`: the exchange hears it before the program's listeners.
    responseTick(() => {
      if (!exchange) return closed();
      exchange.reset();
      deferTick(closed);
    });
  }

  setTimeout(msecs: unknown, callback?: () => void): this {
    this.timeout = timerDuration(msecs, 'msecs');
    if (callback) {
      if (this.timeout === 0) this.removeListener('timeout', callback);
      else this.once('timeout', callback);
    }
    this.activity();
    return this;
  }

  /** Body bytes moved in either direction: the idle timer starts over. */
  activity(): void {
    clearTimeout(this.#timer);
    if (this.timeout === 0 || this.destroyed) return;
    this.#timer = setTimeout(() => this.emit('timeout'), this.timeout);
    this.#timer.unref?.();
  }

  /** `_http_server.js` `socketOnTimeout`: destroyed unless someone listens. */
  onIdle(): void {
    const req = this.#exchange?.req;
    const heard = [
      req && !req.complete && req.emit('timeout', this),
      this._httpMessage?.emit('timeout', this),
      this.server.emit('timeout', this),
    ];
    if (!heard.includes(true)) this.destroy();
  }

  /** `requestTimeout` (`checkConnections` → `socketOnError`): the request has not arrived in full. */
  expire(requestTimeout: number): void {
    const req = this.#exchange?.req;
    if (!req || req.complete || performance.now() - this.#openedAt < requestTimeout) return;
    const err = nodeError(new Error('Request timeout'), 'ERR_HTTP_REQUEST_TIMEOUT');
    if (this.listenerCount('error') === 0) this.on('error', () => {});
    if (this.server.emit('clientError', err, this)) return;
    this.#exchange?.answer(
      new Response(null, {
        status: 408,
        statusText: 'Request Timeout',
        headers: { connection: 'close' },
      }),
    );
    this.destroy(err);
  }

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
  if (socket instanceof ServerSocket) return;
  throw new NotImplementedError(
    'http.Server.connection',
    'only connections from the port registry carry HTTP; there is no parser for a supplied socket',
  );
}
