/**
 * `IncomingMessage` types for server-side request handlers and client-side
 * response objects (`http.request`). Both wrap a fetch `Request`/`Response`
 * into a Node-shape `Readable`.
 *
 * Per ADR-0017 phase 1, the request body is no longer materialised through
 * `arrayBuffer()` before delivery — instead, the underlying
 * `ReadableStream<Uint8Array>` is drained chunk-by-chunk and each chunk is
 * pushed individually so chunked uploads work end-to-end.
 */

import { NotImplementedError, Readable, deferTask, deferTick, unpooledCopy } from '@riftydev/io';
import { asyncContext, runInFrame, runTurn } from '@riftydev/io/internal';
import { Headers } from '@riftydev/io/internal/web-classes';
import { type PortAnswer, type PortRequest, headerIn } from '../port-exchange.ts';
import { type ClientSocket, HttpSocketStream, loopTask } from './client-socket.ts';
import { IncomingMessage, type MessageSocket } from './node-messages.ts';

/**
 * Install `headers` as a lazy, WRITABLE data property (#9, gate G2).
 *
 * `Object.fromEntries(src)` is deferred to first read, then the accessor
 * replaces itself with a plain writable+enumerable+configurable data property.
 * Writability is load-bearing: Express reassigns `req.headers = {...}`
 * (trust-proxy / body-parser), which a getter-only accessor would break. The
 * setter handles the write-before-read path (a reassign before any read drops
 * the lazy getter and honours the value).
 */
type IncomingHeaders = Record<string, string | string[]>;

function materializeHeaders(src: Headers): IncomingHeaders {
  const value: IncomingHeaders = Object.fromEntries(src);
  // Node: `set-cookie` is always an array; fetch iterates each value separately.
  const cookies = src.getSetCookie();
  if (cookies.length > 0) value['set-cookie'] = cookies;
  return value;
}

function materializeRawHeaders(src: Headers, syntheticHost?: string): string[] {
  const pairs: string[] = [];
  let sawHost = false;
  for (const [key, value] of src) {
    if (key.toLowerCase() === 'host') sawHost = true;
    pairs.push(key, value);
  }
  if (syntheticHost && !sawHost) pairs.unshift('host', syntheticHost);
  return pairs;
}

function defineLazyHeaders(
  target: { headers: IncomingHeaders; rawHeaders?: string[] },
  rawHeaders: string[],
  read: () => IncomingHeaders,
): void {
  const materialise = (value: IncomingHeaders): void => {
    Object.defineProperty(target, 'headers', {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  };
  Object.defineProperty(target, 'headers', {
    configurable: true,
    enumerable: true,
    get(): IncomingHeaders {
      const value = read();
      materialise(value);
      return value;
    },
    set(value: IncomingHeaders): void {
      materialise(value);
    },
  });
  Object.defineProperty(target, 'rawHeaders', {
    value: rawHeaders,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** A message that no server or client delivered: nothing is behind its socket. */
class PortRegistrySocket extends HttpSocketStream implements MessageSocket {
  readonly remoteAddress = '127.0.0.1';
  readonly localAddress = '127.0.0.1';
  readonly remotePort = 0;
  readonly localPort = 0;

  setTimeout(): never {
    throw new NotImplementedError(
      'http.IncomingMessage.setTimeout',
      'a message built without its server or ClientRequest has no socket timer',
    );
  }

  override destroy(_err?: Error): this {
    throw new NotImplementedError(
      'http.IncomingMessage.socket.destroy',
      'the per-request port-registry view cannot tear down its shared fetch/preview transport',
    );
  }
}

/** The request a transport delivered; a fetch `Request` is one. */
export interface IncomingMessageInit {
  readonly method: string;
  readonly url: string;
  readonly target?: string;
  readonly headers?: HeadersInit;
  /** They came as the client gave them. */
  readonly rawHeaders?: readonly string[];
  readonly body?: ReadableStream<Uint8Array> | null;
  readonly upgrade?: boolean;
}

/**
 * Drain a fetch `ReadableStream<Uint8Array>` into a Node-shape `Readable`,
 * pushing each chunk separately. The `Readable.from`-style coalescing path is
 * deliberately avoided — callers depend on chunk boundaries (SSE frames,
 * NDJSON, chunked uploads).
 */
interface BodyHooks {
  readonly complete: () => void;
  /** The body is whole after so many bytes (`Content-Length`), whenever its sender ends it. */
  readonly length?: number | undefined;
  /** Its head was a program's: more bytes than that are Node's parser's next request, a broken one. */
  readonly excess?: (() => void) | undefined;
  // Undici's Request owns its abort controller, even after a detached upload's reply.
  readonly request?: { readonly signal: AbortSignal } | undefined;
  /** Whose demand unparks a full message (the message's own by default). */
  readonly reader?: Parked;
  /** The transport delivered a chunk or the end (idle-timeout activity). `false`: the connection is gone. */
  readonly arrived?: (() => boolean) | undefined;
  /** The error `target` is destroyed with when the body fails mid-stream; `null`: not destroyed here. */
  readonly failure?: (err: unknown) => Error | null;
}

// One pending transport read per message. Observing 'data' here would consume
// bytes even when the application never started reading.
export const demand = Symbol('bodyDemand');
interface Parked {
  [demand]?: (() => void) | undefined;
  readonly destroyed: boolean;
}

async function pipeBodyStream(
  body: ReadableStream<Uint8Array> | null,
  target: IncomingMessage | IncomingMessageFromFetch,
  hooks: BodyHooks,
): Promise<void> {
  const onComplete = hooks.complete;
  let left = hooks.length ?? Number.POSITIVE_INFINITY;
  // A head that tells of no body: whether bytes follow it, a read tells.
  let peek = hooks.excess !== undefined && hooks.length === undefined;
  let ended = false;
  if (peek) left = 0;
  const parked = hooks.reader ?? (target as Parked);
  if (body === null) {
    let pushedEnd = false;
    let completed = false;
    const complete = (): void => {
      if (completed) return;
      completed = true;
      onComplete();
    };
    const pushEnd = (): void => {
      if (pushedEnd || target.destroyed) return;
      pushedEnd = true;
      complete();
      target.push(null);
    };
    const armEnd = (): void => {
      target.off('newListener', onNewListener);
      target.off('resume', onResume);
      queueMicrotask(pushEnd);
    };
    const onNewListener = (event: unknown): void => {
      if (event !== 'data' && event !== 'readable' && event !== 'end') return;
      armEnd();
    };
    // `req.resume()` (the canonical "discard an unread body" idiom) attaches no
    // data/readable/end listener, so it must also drive EOF — else 'end' never
    // fires and a consumer that drains-without-listening hangs (Node ends).
    const onResume = (): void => armEnd();
    target.on('newListener', onNewListener);
    target.on('resume', onResume);
    queueMicrotask(complete);
    return;
  }
  const reader = body.getReader();
  // The message's events run in the async context it was made in.
  const frame = asyncContext.c;
  /** A listener's throw is the program's uncaught error, not this pump's; the message ends there. */
  const deliver = (chunk: Uint8Array | null): boolean => {
    try {
      return target.push(chunk);
    } catch (error) {
      deferTask(() => {
        throw error;
      });
      throw responseAbortedError();
    }
  };
  const push = (chunk: Uint8Array | null): boolean =>
    runInFrame(frame, deliver, undefined, [chunk]) as boolean;
  // A failed server pipeline detaches its socket so the handler can reply.
  // Its message is closed, but the exchange still owns the rest of the upload.
  const detached = (): boolean => target instanceof IncomingMessage && !target.socket;
  let terminal: 'eof' | 'cancelled' | undefined;
  const onClose = (): void => {
    parked[demand]?.();
    if (terminal) return;
    if (detached() && !hooks.request?.signal.aborted) {
      hooks.request?.signal.addEventListener('abort', onClose, { once: true });
      return;
    }
    terminal = 'cancelled';
    void reader.cancel().catch(() => {});
  };
  target.once('close', onClose);
  // closed can precede delivery of the final read. Wake a parked push, but
  // leave publication of EOF to the pump after it has processed those bytes.
  void reader.closed.then(
    () => {
      if (terminal) return;
      terminal = 'eof';
      parked[demand]?.();
      // The client can already be destroying a dumped response when EOF wins.
      if (target.destroyed && target instanceof IncomingMessageFromFetch && target._dumped)
        push(null);
    },
    () => {
      // A paused upload sees a peer reset on its next read or reply. Other
      // transport failures reach the pump through the rejected read.
      if (!hooks.request?.signal.aborted) parked[demand]?.();
    },
  );
  const refuse = (excess: () => void): void => {
    terminal = 'cancelled';
    void reader.cancel().catch(() => {});
    excess();
  };
  /** Bytes came after the last one its head told of. */
  const passed = async (): Promise<boolean> => {
    for (;;) {
      const next = await reader.read().catch(() => undefined);
      if (!next || next.done) return false;
      if (next.value?.byteLength) return true;
    }
  };
  try {
    while ((left > 0 || peek) && !terminal && (!target.destroyed || detached())) {
      peek = false;
      // After reset a read can still deliver queued bytes or EOF. Never
      // await new network input from a peer that has already left.
      const read = reader.read();
      const result = hooks.request?.signal.aborted
        ? await Promise.race([read, undefined])
        : await read;
      if (!result) {
        onClose();
        throw responseAbortedError();
      }
      if (hooks.arrived?.() === false) {
        terminal = 'cancelled';
        void reader.cancel().catch(() => {});
        return;
      }
      if (result.done) {
        ended = true;
        break;
      }
      const { value } = result;
      left -= value?.byteLength ?? 0;
      if (left < 0 && hooks.excess) return refuse(hooks.excess);
      if (target.destroyed || target._dumped || !value?.byteLength) continue;
      // A pending read can finish after destroy. Never start a second read
      // just to discover whether a full buffer is the last one.
      const full = !runTurn(() => push(unpooledCopy(value)));
      // `reading`: the ticks of the push read the message out and asked for more (`resume()`).
      if (full && !target._readableState.reading && left > 0 && !terminal && !target.destroyed) {
        await new Promise<void>((resolve) => {
          parked[demand] = resolve;
        });
        parked[demand] = undefined;
      }
    }
    if (terminal === 'cancelled') return;
    // The parser waits for the rest, until the connection ends.
    if (hooks.excess && left > 0 && left !== Number.POSITIVE_INFINITY) return;
    if (target.destroyed && !detached()) {
      onClose();
      return;
    }
    const { excess } = hooks;
    const more = excess && !ended ? passed() : undefined;
    if (more) {
      terminal = 'eof';
      // What its client wrote along with the last byte is here before the end is told.
      const turn = new Promise<undefined>((resolve) => loopTask(() => resolve(undefined)));
      if (await Promise.race([more, turn])) return refuse(excess as () => void);
    }
    runInFrame(frame, onComplete, undefined, []);
    if (!target.destroyed) push(null);
    if (more && (await more)) refuse(excess as () => void);
  } catch (err) {
    if (!target.destroyed) {
      const fail = (): void => {
        const failure = hooks.failure ? hooks.failure(err) : (err as Error);
        if (failure !== null) target.destroy(failure);
      };
      // A server hears of a lost connection in no store.
      runInFrame(hooks.request ? null : frame, fail, undefined, []);
    }
  } finally {
    hooks.request?.signal.removeEventListener('abort', onClose);
    target.off('close', onClose);
    reader.releaseLock();
  }
}

/** What an arriving body tells its connection. */
export interface UploadConnection {
  /** Bytes or the end came. `false`: the connection is gone. */
  readonly arrived: () => boolean;
  /** The end came. */
  readonly complete: () => void;
  readonly excess?: () => void;
}

/** Fill a message with the request that arrived: Node's parser does it after construction. */
export function receive(
  msg: IncomingMessage,
  request: PortRequest | IncomingMessageInit,
  upload?: UploadConnection,
): void {
  const u = new URL(request.url, 'http://localhost/');
  msg.method = request.method;
  const written = 'signal' in request && request.target !== undefined ? request : undefined;
  msg.url = request.target ?? u.pathname + u.search;
  msg.httpVersion = '1.1';
  msg.httpVersionMajor = msg.httpVersionMinor = 1;
  msg.upgrade = 'upgrade' in request && request.upgrade === true;
  const headers = written?.headers ?? new Headers(request.headers as HeadersInit);
  let raw: string[];
  if ('get' in headers) {
    // Node never delivers a bodied request with NEITHER content-length NOR
    // transfer-encoding, but fetch Requests rebuilt across the preview bridge
    // lose content-length (forbidden request header in browsers). Present the
    // honest equivalent — chunked (length unknown, body present) — so
    // typeis-style hasBody() checks (express.json) read the body.
    if (request.body && !headers.has('content-length') && !headers.has('transfer-encoding'))
      headers.set('transfer-encoding', 'chunked');
    const given = 'rawHeaders' in request && request.rawHeaders;
    raw = given ? [...given] : materializeRawHeaders(headers, u.host);
    // The parser's: a value is what stands between its spaces.
  } else raw = headers.flatMap(([name, value]) => [name, value.replace(/^[\t ]+|[\t ]+$/g, '')]);
  const connection = msg.socket as MessageSocket & Parked;
  msg._addHeaderLines(raw, raw.length);
  const length = headerIn(headers, 'content-length');
  const framed = written && headerIn(headers, 'transfer-encoding') === null;
  // Bytes a head promised and nobody sends.
  if (framed && !request.body && Number(length)) return;
  void pipeBodyStream(request.body ?? null, msg, {
    length: length === null ? undefined : Number(length),
    excess: framed ? upload?.excess : undefined,
    request: 'signal' in request ? request : undefined,
    // Node's `_read` resumes the connection.
    reader: connection,
    complete: () => {
      msg.complete = true;
      upload?.complete();
    },
    arrived: upload?.arrived,
    // The client is gone: the connection's close ends the message (`abortIncoming`).
    failure: () => {
      connection.destroy();
      return null;
    },
  });
}

/** `headers` of a head read by the program's client. */
export function joinHeaders(
  pairs: Iterable<readonly [string, string]>,
  joinDuplicateHeaders?: boolean,
): IncomingHeaders {
  const joined: IncomingHeaders = {};
  const { _addHeaderLine } = IncomingMessage.prototype;
  for (const [name, value] of pairs)
    _addHeaderLine.call({ joinDuplicateHeaders }, name, value, joined);
  return joined;
}

/** What a client response shares with its `ClientRequest` (`client-request.ts`). */
export interface ClientResponseLink {
  readonly req: object;
  readonly socket: ClientSocket;
  /** Headers shown to the guest when they differ from the transport's (a decoded body). */
  readonly headers?: Headers;
  readonly joinDuplicateHeaders?: boolean;
  /** A body chunk arrived (idle-timeout activity). */
  activity(): void;
  /** The body is complete, before its end is pushed. */
  complete(): void;
  /** The body broke off before its end: the connection ended (`socketOnEnd`). */
  broken(): void;
}

/** Node's error on a message whose connection ended before the body did. */
export function responseAbortedError(): Error {
  return Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
}

/**
 * Node `IncomingMessage` `destroy` (`_http_incoming.js:241` `_destroy`, `:471`
 * `onError`): destroyed before its body completed it is `aborted`
 * (`'aborted'` at once); a live socket under it is destroyed and awaited; the
 * error then reaches only a listener present at that tick; `'close'` follows.
 */
function destroyIncoming(
  msg: Readable & { aborted: boolean; complete: boolean },
  err: Error | null,
  socket: ClientSocket | null,
  done: (error?: Error | null) => void,
): void {
  if (!msg.readableEnded || !msg.complete) {
    msg.aborted = true;
    msg.emit('aborted');
  }
  const onError = (error: Error | null | undefined): void => {
    done(msg.listenerCount('error') === 0 ? undefined : error);
  };
  if (socket && !socket.destroyed && msg.aborted) {
    socket.destroy(err ?? undefined);
    socket.finished((e) => deferTick(() => onError(e ?? err)));
  } else {
    deferTick(() => onError(err));
  }
}

/**
 * Client response (`http.request`'s `'response'`). Without a link (tests,
 * standalone use) it owns a socket view of its own and no request.
 */
export class IncomingMessageFromFetch extends Readable {
  statusCode: number;
  statusMessage: string;
  complete = false;
  /** Node: `true` once the message is destroyed before its body completed. */
  aborted = false;
  declare headers: IncomingHeaders;
  declare rawHeaders: string[];
  httpVersion = '1.1';
  httpVersionMajor = 1;
  httpVersionMinor = 1;
  /** Request-only fields, `''`/`null` on a client response as in Node. */
  url = '';
  method: string | null = null;
  /** The parser's: an upgrade's response is the transport's, never this one. */
  upgrade = false;
  /** Nulled when the body completes on a keep-alive request (Node frees the socket to its pool). */
  socket: MessageSocket | ClientSocket | null;
  /** The `ClientRequest` this answers (`null` without a link). */
  req: object | null;
  /** Trailers are not exposed by fetch: none arrive, as for a response that sends none. */
  rawTrailers: string[] = [];
  /** Node: nobody can read the body; it is discarded. */
  _dumped = false;
  readonly #link: ClientResponseLink | undefined;
  #trailers: Record<string, string> | undefined;
  declare [demand]: (() => void) | undefined;
  override _read(): void {
    this[demand]?.();
  }
  constructor(response: PortAnswer, link?: ClientResponseLink) {
    super({ objectMode: false });
    this.statusCode = response.status;
    this.statusMessage = response.statusText;
    this.#link = link;
    this.socket = link?.socket ?? new PortRegistrySocket();
    if (link) Object.assign(link.socket._readableState, { dataEmitted: true }); // Response head read.
    this.req = link?.req ?? null;
    const headers = link?.headers ?? response.headers;
    if ('get' in headers)
      defineLazyHeaders(this, materializeRawHeaders(headers), () => materializeHeaders(headers));
    else
      defineLazyHeaders(this, headers.flat(), () =>
        joinHeaders(headers, link?.joinDuplicateHeaders),
      );
    void pipeBodyStream(response.body, this, {
      complete: () => {
        this.complete = true;
        link?.complete();
      },
      arrived: () => {
        link?.activity();
        return true;
      },
      // The connection's end tears the response down (`socketOnEnd`); unlinked, it is ours.
      failure: link
        ? () => {
            link.broken();
            return null;
          }
        : () => responseAbortedError(),
    });
  }

  get connection(): MessageSocket | ClientSocket | null {
    return this.socket;
  }

  set connection(socket: MessageSocket | ClientSocket | null) {
    this.socket = socket;
  }

  get trailers(): Record<string, string> {
    this.#trailers ??= {};
    return this.#trailers;
  }

  set trailers(value: Record<string, string>) {
    this.#trailers = value;
  }

  get headersDistinct(): Record<string, string[]> {
    return distinct(this.rawHeaders);
  }

  get trailersDistinct(): Record<string, string[]> {
    return distinct(this.rawTrailers);
  }

  /** Node: the socket's idle timeout (`'timeout'` reaches this response each time). */
  setTimeout(msecs: unknown, callback?: () => void): this {
    if (callback) this.on('timeout', callback);
    if (this.socket === null) {
      throw new TypeError("Cannot read properties of null (reading 'setTimeout')");
    }
    this.socket.setTimeout(msecs as number);
    return this;
  }

  /** `_http_incoming.js:461` */
  _dump(): void {
    if (this._dumped) return;
    this._dumped = true;
    this.removeAllListeners('data');
    this.resume();
  }

  _destroy(err: Error | null, done: (error?: Error | null) => void): void {
    const socket = this.#link && this.socket === this.#link.socket ? this.#link.socket : null;
    destroyIncoming(this, err, socket, done);
  }
}

function distinct(raw: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = Object.create(null);
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const key = (raw[i] as string).toLowerCase();
    const values = out[key] ?? [];
    values.push(raw[i + 1] as string);
    out[key] = values;
  }
  return out;
}
