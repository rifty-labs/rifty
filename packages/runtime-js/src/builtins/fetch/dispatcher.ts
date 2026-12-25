/**
 * Undici's fetch algorithm and dispatcher (ADR-0676) over `node:http`'s transport (`httpExchange`): to
 * a server of the project, or out through the browser. Undici keeps what a browser transport would
 * take over: the headers sent, redirects, content codings, streaming.
 */
import {
  type HttpExchange,
  type HttpExchangeAnswer,
  type HttpExchangeRequest,
  NotImplementedError,
  httpExchange,
  isLoopbackUrl,
} from '@riftydev/io';
import { Buffer } from '../buffer.ts';
import { holdHostIo } from '../host-async-hold.ts';
import type { SameRealmCallbacks } from '../process-bootstrap-identity.ts';
import type {
  DispatchHandler,
  DispatchOptions,
  DispatchRequest,
  DispatcherBase,
  FetchAlgorithm,
} from './generated/algorithm.js';
import type { FetchClasses } from './generated/classes.js';

/** The process a request is made in. */
export interface FetchCaller {
  readonly owner: SameRealmCallbacks | undefined;
  readonly end: AbortSignal | undefined;
}

export interface FetchTransport {
  fetch(caller: FetchCaller, request: Request): Promise<Response>;
  /** The caller's process's own: `close()` in one ends no other's requests. */
  dispatcher(caller: FetchCaller): DispatcherBase;
}

type Landed = (url: string | undefined) => void;

/** `outsideHeaders`: what a browser request can carry of undici's. */
export function createTransport(
  algorithm: FetchAlgorithm,
  classes: Pick<FetchClasses, 'getResponseState'>,
  outsideHeaders: (request: HttpExchangeRequest) => [string, string][],
): FetchTransport {
  const { kClose, kDestroy, kDispatch } = algorithm.symbols;
  const send: HttpExchange = (request) => {
    // No net and no absence group in this realm.
    if (httpExchange === undefined) throw new NotImplementedError('fetch.loopback');
    if (isLoopbackUrl(new URL(request.url))) return httpExchange(request);
    return httpExchange({ ...request, headers: outsideHeaders(request) });
  };

  class ProcessDispatcher extends algorithm.DispatcherBase {
    readonly #caller: FetchCaller;
    readonly #running = new Map<Exchange, Promise<void>>();

    constructor(caller: FetchCaller) {
      super();
      this.#caller = caller;
    }

    [kDispatch](options: DispatchOptions & { landed?: Landed }, handler: DispatchHandler): boolean {
      const request = new algorithm.DispatchRequest(options.origin, options, handler);
      const exchange = new Exchange(algorithm.errors, request, this.#caller);
      const run = exchange.run(send, options.landed).finally(() => this.#running.delete(exchange));
      this.#running.set(exchange, run);
      return true;
    }

    async #ended(): Promise<void> {
      await Promise.all(this.#running.values());
    }

    [kClose](): Promise<void> {
      return this.#ended();
    }

    [kDestroy](error: unknown): Promise<void> {
      for (const exchange of this.#running.keys()) exchange.fail(error);
      return this.#ended();
    }
  }

  const dispatchers = new WeakMap<object, DispatcherBase>();
  const dispatcher: FetchTransport['dispatcher'] = (caller) => {
    const process = caller.owner ?? caller.end ?? algorithm;
    const own = dispatchers.get(process) ?? new ProcessDispatcher(caller);
    dispatchers.set(process, own);
    return own;
  };
  return {
    dispatcher,
    async fetch(caller, request) {
      let last: string | undefined;
      const landed: Landed = (url) => {
        last = url;
      };
      const response = await algorithm.dispatchFetch(request, {
        dispatch: (options, handler) =>
          dispatcher(caller).dispatch({ ...options, landed } as DispatchOptions, handler),
      });
      // Undici saw the redirects up to the browser's.
      if (last !== undefined) classes.getResponseState(response).urlList.push(new URL(last));
      return response;
    },
  };
}

/** Undici's `client-h1.js`: a zero length is sent only where a payload is expected. */
const PAYLOAD_METHODS = new Set(['PUT', 'POST', 'PATCH', 'QUERY', 'PROPFIND', 'PROPPATCH']);

/** Undici's, where the caller sets none; 0: no limit. */
const TIMEOUT_MS = 300_000;

class Exchange {
  readonly #errors: FetchAlgorithm['errors'];
  readonly #request: DispatchRequest;
  readonly #owner: FetchCaller['owner'];
  readonly #processEnd: FetchCaller['end'];
  readonly #connection = new AbortController();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #answered = false;

  constructor(errors: FetchAlgorithm['errors'], request: DispatchRequest, caller: FetchCaller) {
    this.#errors = errors;
    this.#request = request;
    this.#owner = caller.owner;
    this.#processEnd = caller.end;
  }

  async run(send: HttpExchange, landed?: Landed): Promise<void> {
    const request = this.#request;
    const close = (): void => this.#connection.abort();
    this.#processEnd?.addEventListener('abort', close, { once: true });
    // As a socket: the loop is held while the server's answer is awaited, not its reader.
    const release = holdHostIo(this.#owner);
    try {
      request.onConnect((error) => this.fail(error ?? new this.#errors.RequestAbortedError()));
      if (request.aborted) return;
      if (request.upgrade || request.method === 'CONNECT')
        throw new NotImplementedError('undici.upgrade');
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
      landed?.(answer.landed);
      release();
      await this.#receive(answer);
      // The connection goes with its exchange, an upload it did not wait for too.
      close();
    } catch (error) {
      const { code, syscall } = Object(error) as NodeJS.ErrnoException;
      // One with a syscall is the system's, of a connection its server never accepted.
      const closed = code === 'ECONNRESET' && syscall === undefined;
      this.fail(closed ? new this.#errors.SocketError('other side closed') : error);
    } finally {
      clearTimeout(this.#timer);
      release();
      this.#processEnd?.removeEventListener('abort', close);
    }
  }

  /** In place of the one before; the request holds the process, not its clock. */
  #limit(ms: number, Expired: new () => Error): void {
    clearTimeout(this.#timer);
    if (ms === 0) return;
    this.#timer = setTimeout(() => this.fail(new Expired()), ms);
    (this.#timer as { unref?(): void }).unref?.();
  }

  #awaitHeaders(): void {
    this.#limit(this.#request.headersTimeout ?? TIMEOUT_MS, this.#errors.HeadersTimeoutError);
  }

  fail(error: unknown): void {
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
    const { body, method, contentLength } = this.#request;
    const empty = PAYLOAD_METHODS.has(method) ? { length: 0, stream: null } : null;
    if (body === null) return contentLength === 0 ? empty : null;
    let source: AsyncIterable<Uint8Array | string>;
    if (body instanceof Uint8Array)
      source = (async function* () {
        yield body;
      })();
    else if (Symbol.asyncIterator in body) source = body as AsyncIterable<Uint8Array | string>;
    else throw new NotImplementedError('undici.request.body', 'a FormData, Blob or sync iterable');
    const length = contentLength ?? (body instanceof Uint8Array ? body.byteLength : null);
    const chunks = source[Symbol.asyncIterator]();
    let written = 0;
    const next = async (): Promise<Uint8Array | undefined> => {
      let chunk: Uint8Array | undefined;
      do {
        const { done, value } = await chunks.next();
        chunk = done ? undefined : typeof value === 'string' ? Buffer.from(value) : value;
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
            if (!this.#answered) clearTimeout(this.#timer);
            const chunk = first ?? (await next());
            first = undefined;
            if (signal.aborted) throw signal.reason;
            if (chunk !== undefined) controller.enqueue(chunk);
            // The server reads no more than the stated length: what follows it is looked at here.
            if (chunk === undefined || (written === length && (await next()) === undefined))
              controller.close();
            if (!this.#answered) this.#awaitHeaders();
          } catch (error) {
            this.fail(error);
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
    clearTimeout(this.#timer);
    if (signal.aborted) return void reader?.cancel().catch(() => {});
    request.onResponseStarted();
    const headers = [...answer.headers].flat().map((text) => Buffer.from(text, 'latin1'));
    await deliver((resumed) =>
      request.onHeaders(answer.status, headers, resumed, answer.statusText),
    );
    while (reader && !signal.aborted) {
      const release = holdHostIo(this.#owner);
      this.#limit(request.bodyTimeout ?? TIMEOUT_MS, this.#errors.BodyTimeoutError);
      const { done, value } = await reader.read().finally(release);
      clearTimeout(this.#timer);
      if (done || signal.aborted) break;
      await deliver(() =>
        request.onData(Buffer.from(value.buffer, value.byteOffset, value.byteLength)),
      );
    }
    if (!signal.aborted) request.onComplete([]);
  }
}
