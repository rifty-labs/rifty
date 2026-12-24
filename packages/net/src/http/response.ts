/** Streaming ServerResponse over the port registry's fetch Response (ADR-0154, ADR-0575). */
import {
  EventEmitter,
  NotImplementedError,
  deferTick,
  getDefaultHighWaterMark,
  normalizeEncoding,
  unknownEncodingError,
  unpooledCopy,
  unpooledFromString,
} from '@riftydev/io';
import { isUint8Array, runInFrame } from '@riftydev/io/internal';
import { invalidArgType } from './client-headers.ts';
import { responseTick } from './client-socket.ts';
import {
  type IncomingMessage,
  abortResponse,
  demand,
  dumpUnreadRequest,
  responseAbortedError,
} from './request.ts';
import { STATUS_CODES } from './status-codes.ts';

type WriteCallback = (err?: Error | null) => void;
type Chunk = Uint8Array | string;

// Header values are stored with their ORIGINAL type (numbers stay numbers for
// `getHeader`/`getHeaders` parity); stringified only when the wire `Headers` are
// built in `flushHeaders`. Arrays hold the appended/multi values.
type HeaderValue = string | number | Array<string | number>;
type OutgoingHttpHeaders =
  | Record<string, HeaderValue | undefined>
  | ReadonlyArray<string | number>
  | ReadonlyArray<readonly [string, HeaderValue | undefined]>;

const HTTP_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const INVALID_STATUS_MSG_RE = /[^\t\x20-\x7e\x80-\xff]/;

function headersSentError(action: 'set' | 'write' = 'set'): Error {
  return Object.assign(new Error(`Cannot ${action} headers after they are sent to the client`), {
    code: 'ERR_HTTP_HEADERS_SENT',
  });
}

export const bindRequest = Symbol('bindRequest');

export class ServerResponse extends EventEmitter {
  statusCode = 200;
  statusMessage: string | undefined = undefined;

  private readonly _headers: Record<string, HeaderValue> = Object.create(null);
  private _hasProgressiveHeaders = false;
  private _headersSent = false;
  private _responseFlushed = false;
  private _explicitlyFlushed = false;
  private _committedHead: { status: number; statusText: string; headers: Headers } | null = null;
  readonly writable = true;
  readonly writableHighWaterMark = getDefaultHighWaterMark(false);
  private _ended = false;
  private _finished = false;
  private _destroyed = false;
  private _closed = false;
  private noBody = false;
  private needDrain = false;
  private scheduled = false;
  private callbacks: WriteCallback[] = [];
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private readonly body: ReadableStream<Uint8Array>;
  private resolveResp!: (res: Response | Error) => void;
  private readonly responsePromise: Promise<Response | Error>;
  private detach?: () => void;
  // The Request owns the controller that forwards a disconnect after upload EOF.
  #exchange: { req: IncomingMessage; request: Request } | undefined;
  declare readonly [bindRequest]: (
    request: Request,
    req: IncomingMessage,
    live: Set<ServerResponse>,
  ) => void;

  constructor() {
    super();
    // As in ClientRequest, computed class keys would retain io in the SDK entry.
    this[bindRequest] = this.#bindRequest;
    this.body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.controller = controller;
        },
        pull: () => {
          // A pull also runs on start and when only *some* space opened.
          if (this.needDrain && this.writableLength === 0) this.scheduleFlush();
        },
        cancel: this.#disconnect,
      },
      new ByteLengthQueuingStrategy({ highWaterMark: this.queueSize }),
    );
    this.responsePromise = new Promise((resolve) => {
      this.resolveResp = resolve;
    });
    this.once('finish', this.scheduleClose);
  }

  #disconnect = (): void => {
    this.#reset('client', canceled());
  };

  #bindRequest(request: Request, req: IncomingMessage, live: Set<ServerResponse>): void {
    this.noBody = request.method === 'HEAD';
    const signal = request.signal;
    this.#exchange = { req, request };
    live.add(this);
    req[abortResponse] = (err) =>
      signal.aborted ? this.#disconnect() : this.#reset('request', err ?? undefined);
    const disconnect = (): void => {
      // A parked upload observes the reset at its next read or reply.
      if (req[demand] && !this.headersSent) req.once('close', this.#disconnect);
      else this.#disconnect();
    };
    const dump = (): void => dumpUnreadRequest(req);
    this.once('finish', dump);
    this.detach = () => {
      live.delete(this);
      signal.removeEventListener('abort', disconnect);
      req.removeListener('close', this.#disconnect);
      this.removeListener('finish', dump);
      delete req[abortResponse];
      this.#exchange = undefined;
    };
    signal.addEventListener('abort', disconnect, { once: true });
    if (signal.aborted) disconnect();
  }

  // A zero Node HWM still needs the empty-queue notification from the web stream.
  private get queueSize(): number {
    return Math.max(1, this.writableHighWaterMark);
  }

  get writableLength(): number {
    if (this._finished || this._destroyed) return 0;
    return this.queueSize - (this.controller.desiredSize ?? 0);
  }

  get writableNeedDrain(): boolean {
    return !this._ended && !this._destroyed && this.needDrain;
  }

  get destroyed(): boolean {
    return this._destroyed;
  }

  get closed(): boolean {
    return this._closed;
  }

  get writableFinished(): boolean {
    return this._finished;
  }

  get headersSent(): boolean {
    return this._headersSent;
  }

  get writableEnded(): boolean {
    return this._ended;
  }

  setHeader(name: string, value: string | string[] | number): this {
    if (this._headersSent) throw headersSentError();
    this._hasProgressiveHeaders = true;
    this._headers[name.toLowerCase()] = value;
    return this;
  }

  getHeader(name: string): HeaderValue | undefined {
    return this._headers[name.toLowerCase()];
  }

  removeHeader(name: string): void {
    if (this._headersSent) throw headersSentError();
    delete this._headers[name.toLowerCase()];
  }

  /**
   * Shallow clone of the outgoing headers as a NULL-prototype object (Node
   * shape — does not inherit `Object.prototype`), keyed by lowercased name and
   * preserving each value's original type. Adding/removing keys on the result
   * does not affect the response; array values (from `appendHeader`) are shared
   * by reference, exactly as in Node's `getHeaders()`.
   */
  getHeaders(): Record<string, HeaderValue> {
    return Object.assign(Object.create(null), this._headers);
  }

  /** Lowercased outgoing header names, in insertion order. */
  getHeaderNames(): string[] {
    return Object.keys(this._headers);
  }

  /** Case-insensitive presence check for an outgoing header. */
  hasHeader(name: string): boolean {
    return name.toLowerCase() in this._headers;
  }

  /**
   * Append a value to an outgoing header (Node `appendHeader`). First write of a
   * name behaves like `setHeader`; a repeat merges into an array, preserving
   * insertion slot. Throws `ERR_HTTP_HEADERS_SENT` once headers are flushed.
   */
  appendHeader(name: string, value: string | string[] | number): this {
    if (this._headersSent) throw headersSentError();
    this._hasProgressiveHeaders = true;
    const key = name.toLowerCase();
    const existing = this._headers[key];
    if (existing === undefined) {
      this._headers[key] = value;
      return this;
    }
    const merged: Array<string | number> = Array.isArray(existing) ? [...existing] : [existing];
    if (Array.isArray(value)) merged.push(...value);
    else merged.push(value);
    this._headers[key] = merged;
    return this;
  }

  /**
   * Interim/trailer surfaces (`100 Continue` / `103 Early Hints` / trailing
   * headers) are unmodelable over the single-final-status fetch/SW Response
   * bridge — loud-throw rather than fake-ack the interim or silently drop the
   * trailer (compat ❌, backlog `net/http-server-introspection`).
   */
  writeContinue(): void {
    throw new NotImplementedError(
      'http.ServerResponse.writeContinue',
      'interim 100 Continue is unmodelable over the single-status fetch/SW Response bridge',
    );
  }

  writeEarlyHints(_hints?: Record<string, string | string[]>, _callback?: () => void): void {
    throw new NotImplementedError(
      'http.ServerResponse.writeEarlyHints',
      'interim 103 Early Hints is unmodelable over the single-status fetch/SW Response bridge',
    );
  }

  addTrailers(_headers: Record<string, string> | Array<[string, string]>): void {
    throw new NotImplementedError(
      'http.ServerResponse.addTrailers',
      'trailing headers are unmodelable over the fetch/SW Response bridge',
    );
  }

  writeHead(
    status: number,
    statusMessage?: string | boolean | OutgoingHttpHeaders | null,
    headers?: OutgoingHttpHeaders | null,
  ): this {
    if (this._headersSent) {
      throw headersSentError('write');
    }
    const coercedStatus = coerceStatusCode(status);
    let reason: string | undefined;
    let headerArg: OutgoingHttpHeaders | null | undefined;
    if (typeof statusMessage === 'string') {
      reason = statusMessage;
      headerArg = headers;
    } else {
      reason = undefined;
      headerArg =
        headers !== undefined && headers !== null
          ? headers
          : typeof statusMessage === 'object' && statusMessage !== null
            ? statusMessage
            : undefined;
    }
    if (reason !== undefined) {
      this.statusMessage = reason;
    } else if (!this.statusMessage) {
      this.statusMessage = STATUS_CODES[coercedStatus] || 'unknown';
    }
    this.statusCode = coercedStatus;
    let wireHeaders: Headers;
    if (this._hasProgressiveHeaders) {
      applyProgressiveWriteHeadHeaders(this._headers, headerArg);
      if (INVALID_STATUS_MSG_RE.test(this.statusMessage)) {
        throw Object.assign(new TypeError('Invalid character in statusMessage'), {
          code: 'ERR_INVALID_CHAR',
        });
      }
      wireHeaders = this.#buildHeaders();
    } else {
      if (INVALID_STATUS_MSG_RE.test(this.statusMessage)) {
        throw Object.assign(new TypeError('Invalid character in statusMessage'), {
          code: 'ERR_INVALID_CHAR',
        });
      }
      const directEntries = parseDirectWriteHeadHeaders(headerArg);
      wireHeaders = new Headers();
      for (const [key, value] of directEntries) {
        if (Array.isArray(value)) {
          for (const item of value) wireHeaders.append(key, String(item));
        } else {
          wireHeaders.append(key, String(value));
        }
      }
    }
    this._committedHead = {
      status: coercedStatus,
      statusText: this.statusMessage,
      headers: wireHeaders,
    };
    this._headersSent = true;
    return this;
  }

  #buildHeaders(): Headers {
    const headers = new Headers();
    for (const [k, v] of Object.entries(this._headers)) {
      if (Array.isArray(v)) for (const item of v) headers.append(k, String(item));
      else headers.set(k, String(v));
    }
    return headers;
  }

  /**
   * Flush headers and resolve `responsePromise`. Subsequent `setHeader` calls
   * throw. Called automatically on first `write` or on `end`.
   */
  flushHeaders(): void {
    const wasFlushed = this._responseFlushed;
    this.#flushHeaders();
    if (!wasFlushed && this._responseFlushed && !this.destroyed) {
      this._explicitlyFlushed = true;
    }
  }

  private get nullBodyStatus(): boolean {
    const status = this._committedHead?.status ?? this.statusCode;
    return status === 204 || status === 205 || status === 304 || (status >= 100 && status < 200);
  }

  #flushHeaders(writeCallback?: WriteCallback, implicitContentLength?: number): void {
    if (this._responseFlushed || this.destroyed) return;
    if (this.#exchange?.request.signal.aborted) {
      if (writeCallback) deferTick(() => writeCallback(connectionReset()));
      this.#disconnect();
      return;
    }
    const status = this._committedHead?.status ?? coerceStatusCode(this.statusCode);
    const statusText =
      this._committedHead?.statusText ?? (this.statusMessage || STATUS_CODES[status] || 'unknown');
    if (!this._committedHead) {
      this.statusCode = status;
      if (INVALID_STATUS_MSG_RE.test(statusText)) {
        throw Object.assign(new TypeError('Invalid character in statusMessage'), {
          code: 'ERR_INVALID_CHAR',
        });
      }
      if (!this.statusMessage) this.statusMessage = statusText;
    }
    if (
      implicitContentLength !== undefined &&
      !this.noBody &&
      !this._headersSent &&
      !this.hasHeader('content-length') &&
      !this.hasHeader('transfer-encoding')
    ) {
      this._headers['content-length'] = String(implicitContentLength);
    }
    this._headersSent = true;
    this._responseFlushed = true;
    const headers = this._committedHead
      ? new Headers(this._committedHead.headers)
      : this.#buildHeaders();
    // Null-body statuses (RFC 9110: 204/205/304; fetch spec list incl. 1xx):
    // the Response constructor THROWS on any body, and Node sends none — drop
    // the stream, the chunked framing, AND any content-length `end(chunk)`
    // stamped for the now-dropped body (Node omits it entirely).
    const nullBody = this.nullBodyStatus;
    this.noBody ||= nullBody;
    if (nullBody) {
      headers.delete('content-length');
    }
    // Per RFC 7230 §3.3.1, Content-Length wins; otherwise streaming responses
    // must be chunked. We never know the length up front in streaming mode,
    // so default to chunked when neither is set.
    if (!this.noBody && !headers.has('content-length') && !headers.has('transfer-encoding')) {
      headers.set('transfer-encoding', 'chunked');
    }
    this.resolveResp(
      new Response(this.noBody ? null : this.body, {
        status,
        statusText,
        headers,
      }),
    );
  }

  /** OutgoingMessage is write-only (`_http_outgoing.js` ServerResponse.pipe). */
  pipe(_dest: unknown): void {
    this.emit(
      'error',
      Object.assign(new Error('Cannot pipe, not readable'), { code: 'ERR_STREAM_CANNOT_PIPE' }),
    );
  }

  write(chunk: Chunk, encodingOrCb?: string | null | WriteCallback, cb?: WriteCallback): boolean {
    const prepared = this.prepareWrite(false, chunk, encodingOrCb, cb);
    if (!prepared) return false;
    const { bytes, done } = prepared;
    this.#flushHeaders(done);
    if (this.destroyed) return false;
    if (!bytes) {
      if (done) deferTick(() => done());
      return true;
    }
    if (done) this.callbacks.push(done);
    this.enqueue(bytes);
    if (done && !this.needDrain) this.scheduleFlush();
    return !this.needDrain;
  }

  private enqueue(bytes: Uint8Array): void {
    // A pending read takes a chunk directly, bypassing the web queue. Node still
    // counts that write before reporting success, then drains asynchronously.
    if (this.writableLength + bytes.byteLength >= this.writableHighWaterMark) this.needDrain = true;
    if (bytes.byteLength) this.controller.enqueue(bytes);
    if (this.needDrain && this.writableLength === 0) this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    deferTick(() => {
      this.scheduled = false;
      if (this._destroyed && !this._finished) return;
      if (this.needDrain && this.writableLength !== 0) return;
      const callbacks = this.callbacks;
      this.callbacks = [];
      const drain = this.writableNeedDrain;
      this.needDrain = false;
      const finish = this._ended;
      if (finish && !this._finished) this.finishBody();
      // A drain listener may write the next batch or end the response.
      if (drain) this.emit('drain');
      for (const callback of callbacks) callback(null);
      if (finish) this.emit('finish');
    });
  }

  private finishBody(): void {
    this._finished = true;
    this.controller.close();
  }

  private writeError(done?: WriteCallback): void {
    const error = this._ended
      ? Object.assign(new Error('write after end'), { code: 'ERR_STREAM_WRITE_AFTER_END' })
      : writeDestroyed();
    deferTick(() => {
      done?.(error);
      if (!this.destroyed) this.emit('error', error);
    });
  }

  // _http_outgoing.write_: reject invalid chunks before stream errors, and
  // refuse terminal writes before touching the encoding or copying bytes.
  private prepareWrite(
    ending: boolean,
    chunkOrCb: Chunk | null | WriteCallback | undefined,
    encodingOrCb: string | null | WriteCallback | undefined,
    cb: WriteCallback | undefined,
  ) {
    const endCallback = ending && typeof chunkOrCb === 'function';
    const chunk = endCallback ? undefined : chunkOrCb;
    const encoding = typeof encodingOrCb === 'function' ? undefined : encodingOrCb;
    const callback = endCallback
      ? chunkOrCb
      : typeof encodingOrCb === 'function'
        ? encodingOrCb
        : cb;
    const done = typeof callback === 'function' ? callback : undefined;
    if (ending && this._ended) {
      if (chunk) {
        if (!this.destroyed) this.writeError(done);
      } else if (done && !this._finished) this.once('finish', done as () => void);
      else if (done)
        done(
          Object.assign(new Error('Cannot call end after a stream was finished'), {
            code: 'ERR_STREAM_ALREADY_FINISHED',
          }),
        );
      return;
    }
    if (ending && !chunk) return { done, bytes: undefined };
    if (chunk === null) {
      throw Object.assign(new TypeError('May not write null values to stream'), {
        code: 'ERR_STREAM_NULL_VALUES',
      });
    }
    if (typeof chunk !== 'string' && !isUint8Array(chunk)) {
      throw invalidArgType('chunk', 'of type string or an instance of Buffer or Uint8Array', chunk);
    }
    if (this._ended || this.destroyed) {
      if (!ending) this.writeError(done);
      return;
    }
    if (this.noBody || (!this._responseFlushed && this.nullBodyStatus))
      return { done, bytes: undefined };
    // Writable passes the internal 'buffer' encoding for decoded byte chunks.
    const enc = !encoding || encoding === 'buffer' ? 'utf8' : normalizeEncoding(encoding);
    if (enc === undefined) throw unknownEncodingError(encoding);
    // The guest may reuse its buffer at the callback, before the reader catches up.
    const bytes = typeof chunk === 'string' ? unpooledFromString(chunk, enc) : unpooledCopy(chunk);
    return { done, bytes };
  }

  end(
    chunkOrCb?: Chunk | null | WriteCallback,
    encodingOrCb?: string | null | WriteCallback,
    cb?: WriteCallback,
  ): this {
    const prepared = this.prepareWrite(true, chunkOrCb, encodingOrCb, cb);
    if (this.destroyed) {
      this._ended = true;
      return this;
    }
    if (!prepared) return this;
    const { bytes, done } = prepared;
    const implicitContentLength =
      !this.noBody &&
      !this.headersSent &&
      !this.hasHeader('content-length') &&
      !this.hasHeader('transfer-encoding')
        ? (bytes?.byteLength ?? 0)
        : undefined;
    this.#flushHeaders(undefined, implicitContentLength);
    this._ended = true;
    if (this.destroyed) return this;
    if (done) this.once('finish', done as () => void);
    if (bytes && !this.noBody) this.enqueue(bytes);
    // Like an uncorked socket that accepted the complete body, finish the
    // writable side now. Its callbacks and events still run on the next tick.
    if (!this.needDrain) this.finishBody();
    this.scheduleFlush();
    return this;
  }

  destroy(error?: Error): this {
    this.#reset('response', error);
    return this;
  }

  /** The connection ends in no request's store, whoever ended it (Node). */
  #reset(from: 'request' | 'response' | 'client', error?: Error): void {
    runInFrame(null, () => this.#end(from, error), undefined, []);
  }

  // On explicit server destroy, close the initiating side first.
  #end(from: 'request' | 'response' | 'client', error?: Error): void {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this._finished) return;
    this.removeListener('finish', this.scheduleClose);
    const reset = connectionReset();
    if (!this._responseFlushed) this.resolveResp(reset);
    this.controller.error(reset);
    const callbacks = this.callbacks;
    this.callbacks = [];
    deferTick(() => {
      // A refused write in the server's destroy turn still calls back before close.
      if (from !== 'client') this.scheduleClose();
      const req = this.#exchange?.req;
      if (from !== 'request' && req && !req.readableEnded) req.destroy(responseAbortedError());
      for (const callback of callbacks) callback(error ?? writeDestroyed());
    });
    if (from === 'client') this.scheduleClose();
  }

  private scheduleClose(): void {
    const schedule = this._finished ? responseTick : deferTick;
    schedule(() => {
      if (this._closed) return;
      this.detach?.();
      this.detach = undefined;
      this._destroyed = this._closed = true;
      this.emit('close');
    });
  }

  /** Internal: get the eventual fetch-Response. */
  async toResponse(): Promise<Response> {
    if (this._destroyed && !this._finished && !this._explicitlyFlushed) throw connectionReset();
    const response = await this.responsePromise;
    if (response instanceof Error) throw response;
    return response;
  }

  /**
   * Convenience for tests: await the full body as a string. Returns once
   * `end()` has been called and the stream drained.
   */
  async bodyText(): Promise<string> {
    const resp = await this.toResponse();
    return resp.clone().text();
  }
}

function connectionReset(): Error {
  return Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
}

function writeDestroyed(): Error {
  return Object.assign(new Error('Cannot call write after a stream was destroyed'), {
    code: 'ERR_STREAM_DESTROYED',
  });
}

function canceled(): Error {
  return Object.assign(new Error('write ECANCELED'), { code: 'ECANCELED' });
}

function coerceStatusCode(status: unknown): number {
  const coerced = (status as number) | 0;
  if (coerced < 100 || coerced > 999) {
    throw Object.assign(new RangeError(`Invalid status code: ${String(status)}`), {
      code: 'ERR_HTTP_INVALID_STATUS_CODE',
    });
  }
  return coerced;
}

function applyProgressiveWriteHeadHeaders(
  target: Record<string, HeaderValue>,
  headerArg: OutgoingHttpHeaders | null | undefined,
): void {
  if (headerArg === undefined || headerArg === null) return;
  if (Array.isArray(headerArg)) {
    if (headerArg.length % 2 !== 0) {
      throw Object.assign(
        new TypeError(`The argument 'headers' is invalid. Received ${JSON.stringify(headerArg)}`),
        { code: 'ERR_INVALID_ARG_VALUE' },
      );
    }
    // Pass 1 (Node _http_outgoing.js): validate string keys and clear prior progressive values.
    for (let i = 0; i < headerArg.length; i += 2) {
      const rawKey = (headerArg as ReadonlyArray<unknown>)[i];
      if (typeof rawKey !== 'string') {
        throw invalidArgType('name', 'string', rawKey);
      }
      if (rawKey === '') continue;
      delete target[rawKey.toLowerCase()];
    }
    // Pass 2: skip empty keys, validate and append each value in order.
    for (let i = 0; i < headerArg.length; i += 2) {
      const rawKey = (headerArg as ReadonlyArray<string>)[i]!;
      if (rawKey === '') continue;
      const [, value] = validateHeaderEntry(
        rawKey,
        (headerArg as ReadonlyArray<HeaderValue | undefined>)[i + 1],
        true,
      );
      const lower = rawKey.toLowerCase();
      const current = target[lower];
      if (current === undefined) {
        target[lower] = value;
      } else {
        const merged: Array<string | number> = Array.isArray(current) ? [...current] : [current];
        if (Array.isArray(value)) merged.push(...value);
        else merged.push(value);
        target[lower] = merged;
      }
    }
    return;
  }
  if (typeof headerArg === 'object') {
    const obj = headerArg as Record<string, HeaderValue | undefined>;
    for (const key of Object.keys(obj)) {
      if (key === '') continue;
      const [, validValue] = validateHeaderEntry(key, obj[key], true);
      target[key.toLowerCase()] = validValue;
    }
  }
}

function parseDirectWriteHeadHeaders(
  headerArg: OutgoingHttpHeaders | null | undefined,
): Array<readonly [string, HeaderValue]> {
  const entries: Array<readonly [string, HeaderValue]> = [];
  if (headerArg === undefined || headerArg === null) return entries;
  if (Array.isArray(headerArg)) {
    if (headerArg.length > 0 && Array.isArray(headerArg[0])) {
      for (const item of headerArg as ReadonlyArray<readonly [unknown, HeaderValue | undefined]>) {
        entries.push(validateHeaderEntry(item[0], item[1], false));
      }
      return entries;
    }
    if (headerArg.length % 2 !== 0) {
      throw Object.assign(
        new TypeError(`The argument 'headers' is invalid. Received ${JSON.stringify(headerArg)}`),
        { code: 'ERR_INVALID_ARG_VALUE' },
      );
    }
    for (let i = 0; i < headerArg.length; i += 2) {
      entries.push(
        validateHeaderEntry(
          (headerArg as ReadonlyArray<unknown>)[i],
          (headerArg as ReadonlyArray<HeaderValue | undefined>)[i + 1],
          false,
        ),
      );
    }
    return entries;
  }
  if (typeof headerArg === 'object') {
    for (const [key, value] of Object.entries(headerArg)) {
      entries.push(validateHeaderEntry(key, value, false));
    }
  }
  return entries;
}

function validateHeaderEntry(
  key: unknown,
  value: HeaderValue | undefined,
  allowUndefinedInArray: boolean,
): readonly [string, HeaderValue] {
  if (typeof key !== 'string' || !HTTP_TOKEN_RE.test(key)) {
    throw Object.assign(
      new TypeError(`Header name must be a valid HTTP token ["${String(key)}"]`),
      { code: 'ERR_INVALID_HTTP_TOKEN' },
    );
  }
  if (value === undefined) {
    throw Object.assign(new TypeError(`Invalid value "undefined" for header "${key}"`), {
      code: 'ERR_HTTP_INVALID_HEADER_VALUE',
    });
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item === undefined) {
        if (!allowUndefinedInArray) {
          throw Object.assign(new TypeError(`Invalid value "undefined" for header "${key}"`), {
            code: 'ERR_HTTP_INVALID_HEADER_VALUE',
          });
        }
        continue;
      }
      if (INVALID_STATUS_MSG_RE.test(String(item))) {
        throw Object.assign(new TypeError(`Invalid character in header content ["${key}"]`), {
          code: 'ERR_INVALID_CHAR',
        });
      }
    }
  } else if (INVALID_STATUS_MSG_RE.test(String(value))) {
    throw Object.assign(new TypeError(`Invalid character in header content ["${key}"]`), {
      code: 'ERR_INVALID_CHAR',
    });
  }
  return [key, value];
}
