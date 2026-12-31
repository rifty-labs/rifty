/**
 * `req.socket` of a served request. A registry exchange is one connection: it opens with the
 * request, carries the reply's bytes (`reply.ts`) and closes once the reply is out and the upload
 * here, so Node's per-connection parts (`'connection'`, the idle timeout, `closeAllConnections`) act
 * on it. `server.close()` and the process wait for it only until the program gave the whole answer
 * (ADR-0644).
 */
import {
  Duplex,
  type EventEmitter,
  type WriteChunk,
  deferTick,
  isLoopbackHost,
  unpooledFromString,
} from '@riftydev/io';
import {
  asyncContext,
  bindFrame,
  clearTimeout,
  runInFrame,
  setTimeout,
} from '@riftydev/io/internal';
import type { PortAnswer, PortRequest } from '../port-exchange.ts';
import { nodeError } from './client-headers.ts';
import { handleCompletion, responseTick, timerDuration } from './client-socket.ts';
import { askedAddress } from './exchange.ts';
import {
  type IncomingMessage,
  type MessageSocket,
  type OutgoingMessage,
  refusesTrailers,
} from './node-messages.ts';
import { Reply, connectionReset, refuseHead } from './reply.ts';
import { demand } from './request.ts';
import { familyOf, loopbackEnds } from './socket-peer.ts';

type Done = (err?: Error | null) => void;
type Piece = Pick<WriteChunk, 'chunk' | 'encoding'>;

/**
 * A reader that took nothing for so long is not coming. Node's kernel takes about 2.6 MB in its
 * place, and the program goes on; here `'drain'` waits for the reader (ADR-0154).
 */
const UNREAD_MS = 2_000;
/** The machine's: a program may put a clock of its own over `performance`'s later. */
const now = performance.now.bind(performance);

/** Node hears that its client left a turn or two later, however long they take: an `end()` on its way comes first. */
const afterLeaving = (run: () => void): void => handleCompletion(() => handleCompletion(run));

export class ServerSocket extends Duplex implements MessageSocket {
  readonly remoteAddress: string;
  readonly remoteFamily: string;
  readonly remotePort = 0;
  readonly localAddress: string;
  readonly localPort: number;
  /** Set by the server right after, as in Node. */
  server!: EventEmitter;
  _httpMessage: OutgoingMessage | null = null;
  /** Unset until `setTimeout`, as in Node. */
  declare timeout?: number;
  /** The upload waits for a reader (`request.ts`). */
  declare [demand]?: (() => void) | undefined;
  declare readonly [refusesTrailers]: boolean;
  readonly #openedAt = now();
  #expired = false;
  readonly #reply: Reply;
  /** Held: undici's Request, if it is one, owns the controller its signal follows. */
  readonly #request: PortRequest;
  readonly #answered: () => void;
  #req: IncomingMessage | undefined;
  /** The response is closed; the program may read its upload on. */
  #released = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #unread: ReturnType<typeof setTimeout> | undefined;
  /** Callbacks of pieces that wait behind a blocked write, until they leave (`uncork`). */
  readonly #held: { run: Done }[] = [];
  /** Stops hearing the client. */
  #unwatch: (() => void) | undefined;

  /** `answered`: the program gave the whole answer, neither its reader nor an upload holds the server. */
  constructor(
    localPort: number,
    request: PortRequest,
    answered: () => void,
    highWaterMark?: number,
  ) {
    const options = { allowHalfOpen: true, emitClose: false, decodeStrings: false, highWaterMark };
    super(options);
    this.localPort = localPort;
    // The client's ends, the other way round. Its address is the URL's host (`client.ts`); a page's
    // origin names none.
    const { hostname } = new URL(request.url);
    const asked = askedAddress(isLoopbackHost(hostname) ? hostname : 'localhost');
    const client = loopbackEnds(asked, localPort, 0);
    this.remoteAddress = client.local.address;
    this.remoteFamily = familyOf(client.local) as string;
    this.localAddress = client.remote.address;
    Object.defineProperty(this, refusesTrailers, { value: true });
    this.#request = request;
    this.#answered = answered;
    this.#reply = new Reply(request.method, this.writableHighWaterMark, {
      // Told by `end()` in its own async context if that brought the last byte, else in none.
      whole: () => {
        runInFrame(null, deferTick, undefined, [answered]);
        // Written past the response, whose end would close it: closed as by a client that left.
        if (!this._httpMessage?._headerSent) afterLeaving(() => ServerSocket.release(this));
      },
      gone: () => this.destroy(),
      interim: request.interim,
    });
  }

  // What the server does with a connection is not on the object the program gets.

  /** The request it brought, if its head was one; the client leaving ends both. */
  static carry(socket: ServerSocket, req?: IncomingMessage): Promise<PortAnswer> {
    socket.#req = req;
    const { signal } = socket.#request;
    const left = (): void => {
      const reply = socket.#reply;
      // It has all it wanted. Node hears of it later than of an `end()` that is on its way: of one
      // called up to three turns after the answer's last byte (measured), and the client leaves in one.
      if (reply.bodyWhole && socket._httpMessage?.finished === false)
        afterLeaving(() => handleCompletion(() => socket.destroy()));
      // A parked upload observes the reset at its next read or reply; past the reply, behind what came.
      else if (req && socket[demand] && (!reply.started || socket.#released))
        req.once('close', () => socket.destroy());
      else socket.destroy();
    };
    socket.#unwatch = () => signal.removeEventListener('abort', left);
    if (signal.aborted) left();
    else signal.addEventListener('abort', left, { once: true });
    return socket.#reply.response;
  }

  /**
   * The reply is out: the connection closes, but for the program that reads its upload on. `idleMs`:
   * the server's keep-alive limit, which ends it where the program does not.
   */
  static release(socket: ServerSocket, idleMs = 0): void {
    socket.#released = true;
    if (socket.#req?.complete || socket.writableEnded) socket.destroy();
    else {
      if (idleMs) socket.setTimeout(idleMs);
      socket.#answered();
    }
  }

  /** The upload is here in full, read by the program or not. */
  static arrived(socket: ServerSocket): void {
    if (socket.#released) socket.destroy();
  }

  /** The program waits for the reader (`'drain'`): one that stays away holds no server. */
  static #awaitReader(socket: ServerSocket): void {
    const before = socket.#reply.taken;
    socket.#unread = setTimeout(() => {
      if (socket.#reply.taken > before) ServerSocket.#awaitReader(socket);
      else socket.#answered();
    }, UNREAD_MS);
    socket.#unread.unref?.();
  }

  override _read(): void {}

  override resume(): this {
    this[demand]?.();
    return super.resume();
  }

  // Refused before the stream takes it: after an interim head the response stays usable.
  override write(chunk: unknown, ...rest: unknown[]): boolean {
    if (typeof chunk === 'string' && !this.#reply.started && !this.writableLength)
      refuseHead(chunk, !!this.#request.interim);
    const cb = rest.at(-1);
    if (typeof cb === 'function' && asyncContext.active && this.#reply.blocked) {
      const held = { run: cb as Done };
      this.#held.push(held);
      rest[rest.length - 1] = function (this: unknown, err?: Error | null) {
        held.run.call(this, err);
      };
    }
    const room = super.write(chunk, ...(rest as never[]));
    if (this.writableCorked === 0) this.#bindHeld();
    return room;
  }

  override uncork(): void {
    if (this.writableCorked === 1) this.#bindHeld();
    super.uncork();
  }

  /** Node's kernel takes a piece as it leaves: its callback runs in that context, not the reader's. */
  #bindHeld(): void {
    for (const held of this.#held.splice(0)) held.run = bindFrame(held.run);
  }

  override _write(chunk: string | Uint8Array, encoding: string, done: Done): void {
    this._writev([{ chunk, encoding }], done);
  }

  override _writev(pieces: readonly Piece[], done: Done): void {
    ServerSocket.activity(this);
    if (this.#request.signal.aborted && !this.#reply.started) {
      done(connectionReset());
      return;
    }
    for (const { chunk, encoding } of pieces) {
      this.#reply.write(
        typeof chunk === 'string'
          ? unpooledFromString(chunk, encoding === 'buffer' ? 'utf8' : (encoding as 'utf8'))
          : (chunk as Uint8Array),
      );
    }
    this.#reply.whenReady(
      bindFrame((err) => {
        clearTimeout(this.#unread);
        done(err);
      }),
    );
    if (this.#reply.blocked) ServerSocket.#awaitReader(this);
  }

  override _final(done: Done): void {
    this.#reply.end();
    // The client closes its side in answer.
    this.once('finish', () => this.destroy());
    done();
  }

  _destroy(err: Error | null, cb: (err: Error | null) => void): void {
    clearTimeout(this.#timer);
    clearTimeout(this.#unread);
    this.#unwatch?.();
    this.#reply.end();
    cb(err);
    const closed = (): void => responseTick(() => this.emit('close', !!err));
    const { blocked } = this.#reply;
    const over = (): void => {
      // `net.js`: a write still under way is cancelled as the handle closes.
      if (blocked)
        handleCompletion(() => {
          this.#reply.settle(canceled());
          closed();
        });
      // A handle closes after the ticks under way: a message destroyed with it takes two.
      else responseTick(() => deferTick(() => deferTick(closed)));
    };
    // In no request's async context, whoever ended the connection (Node).
    runInFrame(null, over, undefined, []);
  }

  /** `net.Socket.destroySoon` */
  destroySoon(): void {
    if (this.writable) this.end();
    if (this.writableFinished) this.destroy();
    else this.once('finish', () => this.destroy());
  }

  setTimeout(msecs: unknown, callback?: () => void): this {
    this.timeout = timerDuration(msecs, 'msecs');
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.timeout !== 0 && !this.destroyed) {
      this.#timer = setTimeout(() => this.emit('timeout'), this.timeout);
      this.#timer.unref?.();
    }
    if (callback) {
      if (this.timeout === 0) this.removeListener('timeout', callback);
      else this.once('timeout', callback);
    }
    return this;
  }

  /**
   * Body bytes moved in either direction: the idle timer starts over, in the
   * async context of its `setTimeout()` (as Node). `false`: nobody gets them.
   */
  static activity(socket: ServerSocket): boolean {
    socket.#timer?.refresh?.(); // a fake of the program may have none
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

  /** `requestTimeout` (`checkConnections`): the request has not arrived in full. */
  static expire(socket: ServerSocket, requestTimeout: number): void {
    const req = socket.#req;
    if (socket.#expired || !req || req.complete) return;
    if (now() - socket.#openedAt < requestTimeout) return;
    socket.#expired = true;
    socketOnError.call(socket, nodeError(new Error('Request timeout'), 'ERR_HTTP_REQUEST_TIMEOUT'));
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

/** `_http_server.js` `socketOnError`: the program's to answer, or answered and closed here. */
export function socketOnError(
  this: Duplex & Pick<ServerSocket, 'server'> & Partial<Pick<ServerSocket, '_httpMessage'>>,
  err: unknown,
): void {
  this.removeListener('error', socketOnError);
  if (this.listenerCount('error') === 0) this.on('error', () => {});
  if (this.server.emit('clientError', err, this)) return;
  if (this.writable && !this._httpMessage?._headerSent) {
    const { code } = err as { code?: string };
    const status =
      code === 'ERR_HTTP_REQUEST_TIMEOUT'
        ? '408 Request Timeout'
        : code === 'HPE_HEADER_OVERFLOW'
          ? '431 Request Header Fields Too Large'
          : '400 Bad Request';
    this.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  }
  this.destroy(err as Error);
}

function canceled(): Error {
  return Object.assign(new Error('write ECANCELED'), {
    errno: -125,
    code: 'ECANCELED',
    syscall: 'write',
  });
}
