/**
 * The socket a client `ClientRequest` reports (`'socket'`, `req.socket`,
 * `res.socket`): `net.Socket`'s part in Node's `_http_client.js`, played by one
 * transport exchange (port registry, sibling realm, host `fetch`). Its
 * `destroy` aborts the exchange; the exchange failing is its `'error'`, the
 * response body breaking off is its `'end'` (a FIN: fetch tells no RST apart).
 * What is real here: those events, the idle timer (`setTimeout`, re-armed by
 * body chunks), and the TCP options the transports already hold. Its addresses
 * are not known to rifty: `undefined` (compat `http.md`).
 */
import {
  Duplex,
  type EventEmitter,
  NotImplementedError,
  deferPending,
  deferTask,
  loadBuiltin,
  pollEnded,
  rootStreamTick as responseTick,
} from '@riftydev/io';
import {
  asyncContext,
  bindFrame,
  clearTimeout,
  keptSetImmediate,
  runInFrame,
  setTimeout,
} from '@riftydev/io/internal';
import { AbortController } from '@riftydev/io/internal/web-classes';
import { clientConnections, loopTurn } from '../port-registrations.ts';
import { invalidArgType, outOfRange } from './client-headers.ts';

export function timerDuration(value: unknown, name: string): number {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value);
  if (!(value >= 0) || !Number.isFinite(value)) {
    throw outOfRange(name, 'a non-negative finite number', value);
  }
  return value;
}

export function socketClosedError(): Error {
  return Object.assign(new Error('Socket is closed'), { code: 'ERR_SOCKET_CLOSED' });
}

export function socketClosedBeforeConnectionError(): Error {
  return Object.assign(new Error('Socket closed before the connection was established'), {
    code: 'ERR_SOCKET_CLOSED_BEFORE_CONNECTION',
  });
}

/** The fields in Node's order: a `listen` error alone has `code` first. */
export function systemError(syscall: string, code: string, errno: number): Error {
  return Object.assign(new Error(`${syscall} ${code}`), { errno, code, syscall });
}

export function socketRefusal(member: string, hint: string): NotImplementedError {
  return new NotImplementedError(`http.ClientRequest.${member}`, hint);
}

/** Chromium and undici connect with TCP_NODELAY on; Nagle cannot be turned back on. */
export function assertNoDelay(member: string, noDelay: unknown): void {
  if (noDelay === undefined || noDelay) return;
  throw socketRefusal(
    member,
    'the browser/host fetch owns the connection and runs it with TCP_NODELAY; Nagle cannot be enabled',
  );
}

/**
 * TCP keep-alive is on in both transports; it cannot be turned off. The initial
 * delay stays the transport's (Chromium 45 s, undici 60 s): declared in compat.
 */
export function assertKeepAlive(member: string, enable: unknown): void {
  if (enable) return;
  throw socketRefusal(
    member,
    'the browser/host fetch owns the connection and keeps TCP keep-alive on; it cannot be disabled',
  );
}

/**
 * The host fetch's report that the server closed the connection (its FIN):
 * undici's `other side closed`. Chromium names no cause: its failure stays the
 * socket's `'error'` (compat `http.md`).
 */
export function closedByPeer(err: unknown): boolean {
  const cause = (err as { cause?: { code?: unknown; message?: unknown } } | null)?.cause;
  return cause?.code === 'UND_ERR_SOCKET' && cause.message === 'other side closed';
}

/**
 * The host fetch's connect failure (undici's `cause`): the socket's own error, the
 * one Node's socket emits — a system error (`connect ECONNREFUSED …`, `code`,
 * `syscall`) or the TLS handshake's (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`,
 * `ERR_TLS_CERT_ALTNAME_INVALID`); undici's own (`UND_ERR_*`) is not a socket's.
 * Chromium names no cause (compat `http.md`).
 */
export function systemCause(err: unknown): Error | undefined {
  const cause = (err as { cause?: { code?: unknown; syscall?: unknown } } | null)?.cause;
  if (typeof cause?.code !== 'string') return undefined;
  return typeof cause.syscall === 'string' || !cause.code.startsWith('UND_ERR_')
    ? (cause as Error)
    : undefined;
}

/** Node onStreamRead at UV_EOF. Start EOF processing even without a reader. */
export function peerEOF(socket: Duplex): void {
  socket.push(null);
  socket.read(0);
}

/** Sockets whose `'connect'`, or `'secureConnect'`, is out, until the writes that waited for it are told. */
export const connected = new WeakSet<object>();

/** A handle's completion: a later turn of the loop, after every tick queued now. */
export function loopTask(run: () => void): void {
  loopTurn(() => deferTask(run), setTimeout);
}

/** Complete shutdown or close in the guest's immediate queue, after the current ticks. */
export function handleCompletion(run: () => void): void {
  const setImmediate = (keptSetImmediate() ??
    loadBuiltin('timers')?.setImmediate ??
    globalThis.setImmediate) as ((fn: () => void) => unknown) | undefined;
  if (setImmediate) setImmediate(() => deferTask(run));
  else loopTask(run);
  pollEnded();
}

export const kFamily = Symbol('family');

/** HTTP owns the wire. Only the message can write through fetch. */
export class HttpSocketStream extends Duplex {
  override _read(): void {}

  override write(..._args: unknown[]): boolean {
    throw new NotImplementedError('http.socket.write', 'write to the HTTP message instead');
  }

  override end(..._args: unknown[]): this {
    throw new NotImplementedError('http.socket.end', 'end the HTTP message instead');
  }
}

interface Target {
  readonly protocol: string;
  readonly host: string;
  readonly port: number;
}

export class ClientSocket extends HttpSocketStream {
  #family: unknown;
  readonly #target: Target | undefined;

  constructor(target?: Target, options: object = { allowHalfOpen: true }) {
    super({ ...options, emitClose: false } as object);
    this.#target = target;
  }

  // Agent-owned sockets can be handed to another waiter for the same target.
  assignmentError(target: Target): Error | undefined {
    if (
      this.used ||
      this.destroyed ||
      this.#target?.protocol !== target.protocol ||
      this.#target.host !== target.host ||
      this.#target.port !== target.port
    )
      return socketRefusal('onSocket', 'expected an unused socket for this request');
  }

  /** The `family` it connects with; no own property, a program sees those. */
  get [kFamily](): unknown {
    return this.#family;
  }

  set [kFamily](family: unknown) {
    this.#family = family;
  }

  /** Only a registered local HTTP handler can report a connect event. */
  connecting = false;
  /** The program's own `lookup` has answered: the connection goes out. */
  sought?: Promise<void>;
  /** `_http_client.js`: the request already heard this socket's error. */
  _hadError = false;
  /** The `ClientRequest` this socket carries (`_http_client.js` `tickOnSocket`). */
  _httpMessage: EventEmitter | null = null;
  /** While a request is given it in the tick it hears of its socket in: runs it there. */
  declare tick?: (run: () => void) => void;
  /** `net.Socket.timeout`: the idle timeout armed, ms. */
  timeout = 0;
  readonly #exchange = new AbortController();
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #open = { timed: false };
  /** Its handle calls back in the store of the request it carries, not of who destroys it. */
  #frame = asyncContext.c;
  #error: Error | null = null;
  #onWritableEnd: (() => void) | null = null;

  /** Aborted when the socket is destroyed: the transport exchange's signal. */
  get signal(): AbortSignal {
    return this.#exchange.signal;
  }

  /** Called in the request's own async context. */
  carries(): void {
    this.#frame = asyncContext.c;
  }

  /** `net.Socket.setTimeout`: `'timeout'` after `msecs` without activity; 0 disables. */
  setTimeout(msecs: unknown, callback?: () => void): this {
    if (this.destroyed) return this;
    this.timeout = timerDuration(msecs, 'msecs');
    this.stopIdle();
    this.activity();
    // Behind the timer: a call out of a `'newListener'` sets its own.
    if (callback) {
      if (this.timeout === 0) this.removeListener('timeout', callback);
      else this.once('timeout', callback);
    }
    return this;
  }

  setNoDelay(noDelay?: unknown): this {
    assertNoDelay('socket.setNoDelay', noDelay);
    return this;
  }

  setKeepAlive(enable?: unknown, _initialDelay?: unknown): this {
    assertKeepAlive('socket.setKeepAlive', enable);
    return this;
  }

  /**
   * `net.Socket.destroy`: aborts the exchange; `'error'` (with `err`) on the
   * next tick, `'close'` when the handle has closed: a later task.
   */
  _destroy(err: Error | null, cb: (err: Error | null) => void): void {
    this.connecting = false;
    clientConnections.delete(this.#open);
    this.stopIdle();
    this.#exchange.abort();
    this.#error = err;
    cb(err);
    if (this.retired) return;
    const closed = () => responseTick(() => this.retired || this.tellClose(!!err));
    const over = () => {
      // As one whose callback throws: it closes all the same.
      let cancelled = true;
      try {
        cancelled = this.cancel();
      } finally {
        if (cancelled) handleCompletion(closed);
        else closed();
      }
    };
    runInFrame(this.#frame, handleCompletion, undefined, [over]);
  }

  /** The handle has closed. A parser that is amid a chunk of its bytes waits with it. */
  tellClose(failed: boolean): void {
    this.emit('close', failed);
  }

  /** Tells a write under way that the handle is closed; `false`: there is none. */
  protected cancel(): boolean {
    return false;
  }

  /** Its process is over: it closes, and tells nobody. */
  get retired(): boolean {
    return false;
  }

  // The shutdown completes in this turn of the loop: with a turn of its own, a due timer runs before
  // the socket's 'close' (#1735). Behind its jobs: they still find the connection open.
  override _final(cb: (err?: Error) => void): void {
    runInFrame(this.#frame, deferPending, undefined, [cb]);
  }

  /** `net.Socket.destroySoon`: the writable side (the request body) ends, then the socket closes. */
  destroySoon(): void {
    if (this.destroyed) return;
    if (this.writable) {
      // First: what the request holds still goes out.
      this.#onWritableEnd?.();
      (Duplex.prototype.end as () => void).call(this);
    }
    if (this.writableFinished) this.destroy();
    else this.once('finish', () => this.destroy());
  }

  /** A request has already bound its body to this exchange. */
  get used(): boolean {
    return this.#onWritableEnd !== null;
  }

  /** The request body's end, which `destroySoon` performs. */
  onWritableEnd(end: () => void): void {
    this.#onWritableEnd = end;
    this.#timer?.ref?.();
    clientConnections.add(this.#open);
  }

  /** Its request is over: Node's goes to the next request, to the pool, where it holds nothing, or to an upgrade. */
  idle(): void {
    clientConnections.delete(this.#open);
  }

  /**
   * The peer ended the connection (its FIN): `'end'`; then, as a `net.Socket`
   * without `allowHalfOpen`, this side ends too and the socket closes.
   */
  peerEnded(): void {
    // After destroySoon, local shutdown completes before the peer's answering FIN.
    if (this.destroyed || this.writableEnded || !this.readable) return;
    this.once('end', () => this.destroySoon());
    peerEOF(this);
  }

  /**
   * `stream.finished(socket, cb)` on a destroyed socket: `cb` on the next tick
   * with its error (a premature close, which callers drop, as `null`). Not at
   * its `'close'`: Node's response `'close'` precedes the socket's (matrix
   * cells `mid-body/res.destroy()`).
   */
  finished(cb: (err: Error | null) => void): void {
    responseTick(() => cb(this.#error));
  }

  /** Bytes moved for the request: restart the idle timer. */
  activity(): void {
    if (this.timeout === 0 || this.destroyed) return;
    // As Node: one timer, in the async context of `setTimeout()`, whoever moves the bytes.
    if (this.#timer?.refresh) {
      this.#timer.refresh();
      this.#open.timed = true;
      return;
    }
    this.stopIdle(); // A page's timers have none, a program's fakes may not.
    this.#timer = setTimeout(() => {
      this.#open.timed = false;
      this.emit('timeout');
    }, this.timeout);
    // Node's timer never holds the process; a request's does here, for its transport.
    if (!this.used) this.#timer.unref?.();
    this.#open.timed = true;
  }

  protected stopIdle(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#open.timed = false;
  }
}

const unanswered = (name: string): PropertyDescriptor & ThisType<object> => ({
  // Copying the socket reads what is enumerable, and in Node throws at no moment.
  enumerable: false,
  configurable: true,
  get(): never {
    throw new NotImplementedError(
      `tls.TLSSocket.${name}`,
      'the browser checks the certificate with the request and tells only by its answer; read it once that came',
    );
  },
  set(value: unknown) {
    Object.defineProperty(this, name, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  },
});
const UNANSWERED = /* @__PURE__ */ (() => ({
  authorized: unanswered('authorized'),
  authorizationError: unanswered('authorizationError'),
}))();
/** Node knows from the handshake on; here nobody does until the answer. */
export function certificateAsked(socket: object): void {
  Object.defineProperties(socket, UNANSWERED);
}
/** The answer came: the browser took the certificate. */
export function certificateTaken(socket: object): void {
  if (Object.getOwnPropertyDescriptor(socket, 'authorized')?.get)
    Object.assign(socket, { authorized: true, authorizationError: null });
}

/** `tls.TLSSocket.prototype`'s own of Node 24.16.0: the browser keeps its TLS to itself. */
const TLS_METHODS =
  'disableRenegotiation renegotiate exportKeyingMaterial setMaxSendFragment setServername setSession getPeerCertificate getCertificate getPeerX509Certificate getX509Certificate setKeyCert getCipher getSharedSigalgs getEphemeralKeyInfo getFinished getPeerFinished getProtocol getSession getTLSTicket isSessionReused enableTrace'.split(
    ' ',
  );
export function refusesTls(socket: object): void {
  for (const name of TLS_METHODS)
    Object.defineProperty(socket, name, {
      value() {
        throw new NotImplementedError(`tls.TLSSocket.${name}`);
      },
      writable: true,
      configurable: true,
    });
}

/** A `net.Socket` that will be secured, as Node makes it. */
export function startsTls(socket: object): void {
  Object.assign(socket, {
    encrypted: true,
    authorized: false,
    authorizationError: null,
    secureConnecting: true,
  });
  refusesTls(socket);
}
/** Its handshake as the program sees it: over on a later turn. */
export function securesLater(
  socket: ClientSocket & { secureConnecting?: boolean },
  over: () => void,
): void {
  const secured = (): void => {
    if (socket.destroyed) return;
    socket.secureConnecting = false;
    certificateAsked(socket);
    socket.emit('secure');
    socket.emit('secureConnect');
    over();
  };
  loopTask(bindFrame(secured));
}

/** The browser verifies TLS at fetch: `'secureConnect'` tells that it may ask, as on `tls.connect`'s own socket. */
export class TlsExchange extends ClientSocket {
  readonly encrypted = true;
  secureConnecting = true;
  authorized = false;
  readonly authorizationError = null;
  /** Its handle calls back in the store of who made it, until `asyncReset`. */
  #maker = asyncContext.c;
  /** The handshake as the program sees it: over on a later turn, as in Node. */
  secures(): void {
    loopTask(() => runInFrame(this.#maker, this.secured, this, []));
  }
  /** Node's handle, given to a request that waited in the agent's queue. */
  asyncReset(): void {
    this.#maker = asyncContext.c;
  }
  secured(): void {
    if (!this.secureConnecting || this.destroyed) return;
    this.secureConnecting = false;
    certificateAsked(this);
    connected.add(this);
    this.emit('secureConnect');
  }
  static {
    refusesTls(TlsExchange.prototype);
  }
}

export { responseTick };
