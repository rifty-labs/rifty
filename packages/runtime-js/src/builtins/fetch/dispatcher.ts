/**
 * Undici's fetch algorithm (ADR-0676) over `node:http`'s transport (`httpExchange`): to
 * a server of the project, or out through the browser. Undici keeps what a browser transport would
 * take over: the headers sent, redirects, content codings, streaming.
 */
import {
  type HttpExchange,
  type HttpExchangeAnswer,
  type HttpExchangeOver,
  type HttpExchangeRequest,
  NotImplementedError,
  deferTask,
  exchangeOver,
  httpExchange,
  isLoopbackUrl,
  primordials,
} from '@riftydev/io';
import { AbortController } from '@riftydev/io/internal/web-classes';
import { invalidArgType } from '../../internal/node-received.ts';
import { Buffer } from '../buffer.ts';
import { holdHostIo } from '../host-async-hold.ts';
import type { SameRealmCallbacks } from '../process-bootstrap-identity.ts';
import type { DispatchRequest, FetchAlgorithm } from './generated/algorithm.js';
import type { FetchClasses } from './generated/classes.js';

/** The process a request is made in. */
export interface FetchCaller {
  readonly owner: SameRealmCallbacks | undefined;
  readonly end: AbortSignal | undefined;
  /** The program's own `connect` is in place. */
  readonly over?: HttpExchangeOver | undefined;
}

export type FetchTransport = (caller: FetchCaller, request: Request) => Promise<Response>;

type Landed = (url: string | undefined) => void;

/** `outside`: a redirect's request, through the browser. */
export function createTransport(
  algorithm: FetchAlgorithm,
  classes: Pick<FetchClasses, 'getResponseState'>,
  outside: (
    exchange: HttpExchange,
    request: HttpExchangeRequest,
    caller: FetchCaller,
  ) => Promise<HttpExchangeAnswer>,
): FetchTransport {
  const send = (request: HttpExchangeRequest, caller: FetchCaller) => {
    // No net and no absence group in this realm.
    if (httpExchange === undefined) throw new NotImplementedError('fetch.loopback');
    return isLoopbackUrl(new URL(request.url))
      ? httpExchange(request)
      : outside(httpExchange, request, caller);
  };
  return async (caller, asked) => {
    let last: string | undefined;
    const landed: Landed = (url) => {
      last = url;
    };
    const response = await algorithm.dispatchFetch(asked, {
      dispatch(options, handler) {
        let request: DispatchRequest;
        try {
          request = new algorithm.DispatchRequest(options.origin, options, handler);
        } catch (error) {
          handler.onError(error);
          return false;
        }
        const untaken: HttpExchange = (it) => send(it, caller);
        void new Exchange(algorithm.errors, request, caller).run((sent) => {
          const over = caller.over ?? exchangeOver?.(new URL(sent.url));
          return over ? over(sent, untaken) : untaken(sent);
        }, landed);
        return true;
      },
    });
    // Undici saw the redirects up to the browser's.
    if (last !== undefined) classes.getResponseState(response).urlList.push(new URL(last));
    return response;
  };
}

/** Undici's `client-h1.js`: a zero length is sent only where a payload is expected. */
const PAYLOAD_METHODS = new Set(['PUT', 'POST', 'PATCH', 'QUERY', 'PROPFIND', 'PROPPATCH']);

/**
 * Undici's `AsyncWriter.write`: a piece of a streamed body is as long as `Buffer.byteLength` counts
 * (which refuses what is not a string or bytes) and goes out as `socket.write` takes it.
 */
function bytesOf(piece: unknown): Uint8Array {
  if (Buffer.byteLength(piece as string) === 0) return new Uint8Array(0);
  if (typeof piece === 'string') return Buffer.from(piece);
  if (primordials.ArrayBufferIsView(piece)) {
    const { buffer, byteOffset, byteLength } = piece as ArrayBufferView;
    return new Uint8Array(buffer, byteOffset, byteLength);
  }
  throw invalidArgType(
    '"chunk" argument',
    'of type string or an instance of Buffer, TypedArray, or DataView',
    piece,
  );
}

/** Undici's, for the head and between two pieces of the body. */
const TIMEOUT_MS = 300_000;

// As a socket roots undici's request: the exchange reaches the caller's Request, whose
// AbortController the caller's signal holds only weakly. One waiting on the guest alone (an upload
// that stalls) has no other root, and a GC would take the abort with it. Out through the browser:
// `activeRequests` (`network.ts`).
const inFlight = new (primordials.SafeSet as SetConstructor)<Exchange>();

class Exchange {
  readonly #errors: FetchAlgorithm['errors'];
  readonly #request: DispatchRequest;
  readonly #owner: FetchCaller['owner'];
  readonly #processEnd: FetchCaller['end'];
  readonly #connection = new AbortController();
  #timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  #answered = false;

  constructor(errors: FetchAlgorithm['errors'], request: DispatchRequest, caller: FetchCaller) {
    this.#errors = errors;
    this.#request = request;
    this.#owner = caller.owner;
    this.#processEnd = caller.end;
  }

  async run(send: HttpExchange, landed: Landed): Promise<void> {
    const request = this.#request;
    const close = (): void => this.#connection.abort();
    this.#processEnd?.addEventListener('abort', close, { once: true });
    // As a socket: the loop is held while the server's answer is awaited, not its reader.
    const release = holdHostIo(this.#owner, 'TCPSocketWrap');
    inFlight.add(this);
    try {
      request.onConnect((error) => this.#fail(error ?? new this.#errors.RequestAbortedError()));
      if (request.aborted) return;
      // Not relative to the origin: a path of `//name/` is a path.
      const url = new URL(new URL(request.origin).origin + request.path);
      const body = await this.#body();
      if (request.aborted || this.#connection.signal.aborted) return;
      this.#awaitHeaders();
      const answer = await send({
        url: url.href,
        method: request.method,
        headers: this.#headers(url, body),
        body: body?.stream ?? null,
        signal: this.#connection.signal,
      });
      this.#answered = true;
      landed(answer.landed);
      release();
      await this.#receive(answer);
      // The connection goes with its exchange, an upload it did not wait for too.
      close();
    } catch (error) {
      const { code, syscall } = Object(error) as NodeJS.ErrnoException;
      // One with a syscall is the system's, of a connection its server never accepted.
      const closed = code === 'ECONNRESET' && syscall === undefined;
      this.#fail(closed ? new this.#errors.SocketError('other side closed') : error);
    } finally {
      globalThis.clearTimeout(this.#timer);
      release();
      inFlight.delete(this);
      this.#processEnd?.removeEventListener('abort', close);
    }
  }

  /** In place of the one before; the request holds the process, not its clock. The program's timers, as undici's. */
  #limit(Expired: new () => Error): void {
    globalThis.clearTimeout(this.#timer);
    this.#timer = globalThis.setTimeout(() => this.#fail(new Expired()), TIMEOUT_MS);
    (this.#timer as { unref?(): void }).unref?.();
  }

  #awaitHeaders(): void {
    this.#limit(this.#errors.HeadersTimeoutError);
  }

  #fail(error: unknown): void {
    const request = this.#request;
    if (request.aborted || request.completed || this.#processEnd?.aborted) return;
    request.onError(error);
    this.#connection.abort();
  }

  /** Nothing goes out before the body's first bytes, and a stated length must hold. */
  async #body(): Promise<{
    length: number | null;
    stream: ReadableStream<Uint8Array> | null;
  } | null> {
    const { body, method, contentLength: length } = this.#request;
    const empty = PAYLOAD_METHODS.has(method) ? { length: 0, stream: null } : null;
    if (body === null) return length === 0 ? empty : null;
    const chunks = body[Symbol.asyncIterator]();
    let written = 0;
    const next = async (): Promise<Uint8Array | undefined> => {
      let chunk: Uint8Array | undefined;
      do {
        const { done, value } = await chunks.next();
        if (done) chunk = undefined;
        else
          try {
            chunk = bytesOf(value);
          } catch (error) {
            // As undici's `for await`: the source is closed before the refusal goes on.
            await Promise.resolve(chunks.return?.()).catch(() => {});
            throw error;
          }
      } while (chunk?.byteLength === 0);
      written += chunk?.byteLength ?? 0;
      if (length !== null && (chunk === undefined ? written !== length : written > length))
        throw new this.#errors.RequestContentLengthMismatchError();
      return chunk;
    };
    // The first bytes may never come.
    const { signal } = this.#connection;
    let first = await new Promise<Uint8Array | undefined>((resolve, reject) => {
      signal.addEventListener('abort', () => resolve(undefined), { once: true });
      next().then(resolve, reject);
    });
    if (first === undefined) return empty;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          try {
            // No answer is late while the upload waits for its own program.
            if (!this.#answered) globalThis.clearTimeout(this.#timer);
            const chunk = first ?? (await next());
            first = undefined;
            if (chunk !== undefined) controller.enqueue(chunk);
            // The server reads no more than the stated length: what follows it is looked at here.
            if (chunk === undefined || (written === length && (await next()) === undefined))
              controller.close();
            if (!this.#answered) this.#awaitHeaders();
          } catch (error) {
            this.#fail(error);
            controller.error(error);
          }
        },
        cancel: () => void chunks.return?.(),
      },
      { highWaterMark: 0 },
    );
    return { length, stream };
  }

  #headers(url: URL, body: { length: number | null } | null): [string, string][] {
    const { reset, method, host, headers } = this.#request;
    const sent: [string, string][] = [
      ['host', host ?? url.host],
      ['connection', (reset ?? method === 'HEAD') ? 'close' : 'keep-alive'],
    ];
    for (let i = 0; i < headers.length; i += 2)
      for (const value of [headers[i + 1] ?? ''].flat()) sent.push([headers[i] as string, value]);
    if (body?.length === null) sent.push(['transfer-encoding', 'chunked']);
    else if (body) sent.push(['content-length', String(body.length)]);
    return sent;
  }

  /** The answer, handed over as undici's parser hands it: paused while its reader is behind. */
  async #receive(answer: HttpExchangeAnswer): Promise<void> {
    const request = this.#request;
    const { signal } = this.#connection;
    const reader = answer.body?.getReader();
    let resume = (): void => {};
    signal.addEventListener('abort', () => {
      resume();
      void reader?.cancel().catch(() => {});
    });
    const deliver = async (run: (resumed: () => void) => boolean | undefined): Promise<void> => {
      const resumed = new Promise<void>((resolve) => {
        resume = resolve;
      });
      if (run(() => resume()) === false && !signal.aborted) await resumed;
    };
    globalThis.clearTimeout(this.#timer);
    if (signal.aborted) return void reader?.cancel().catch(() => {});
    request.onResponseStarted();
    const headers = [...answer.headers].flat().map((text) => Buffer.from(text, 'latin1'));
    await deliver((resumed) =>
      request.onHeaders(answer.status, headers, resumed, answer.statusText),
    );
    while (reader && !signal.aborted) {
      const release = holdHostIo(this.#owner, 'TCPSocketWrap');
      this.#limit(this.#errors.BodyTimeoutError);
      const { done, value } = await reader
        .read()
        .catch(async (error) => {
          // As a socket's close, an event of its own: undici drops what its reader is about to take.
          // An ending program gets no more events, and must not stay held.
          if (!signal.aborted)
            await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => resolve(), { once: true });
              deferTask(resolve);
            });
          throw error;
        })
        .finally(release);
      globalThis.clearTimeout(this.#timer);
      if (done || signal.aborted) break;
      await deliver(() =>
        request.onData(Buffer.from(value.buffer, value.byteOffset, value.byteLength)),
      );
    }
    if (!signal.aborted) request.onComplete([]);
  }
}
