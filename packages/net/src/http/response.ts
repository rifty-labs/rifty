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
import { isUint8Array } from '@riftydev/io/internal';
import { invalidArgType, invalidArgValue, nodeError } from './client-headers.ts';
import { responseTick } from './client-socket.ts';
import {
  type IncomingMessage,
  abortResponse,
  demand,
  dumpUnreadRequest,
  responseAbortedError,
} from './request.ts';
import { ServerSocket } from './server-socket.ts';
import { STATUS_CODES } from './status-codes.ts';

type WriteCallback = (err?: Error | null) => void;
type Chunk = Uint8Array | string;

// Kept with their ORIGINAL type (numbers stay numbers for `getHeader`/`getHeaders`
// parity) until the head is stored. Arrays hold the appended/multi values.
type HeaderValue = string | number | Array<string | number>;
type WriteHeadHeaders = Record<string, HeaderValue> | readonly HeaderValue[];

function headersSentError(action: string): Error {
  return nodeError(
    new Error(`Cannot ${action} headers after they are sent to the client`),
    'ERR_HTTP_HEADERS_SENT',
  );
}

export interface ServerResponseOptions {
  readonly highWaterMark?: number | undefined;
  readonly rejectNonStandardBodyWrites?: boolean | undefined;
}

/** The program puts its own fields on a response: rifty's are `#private`, the rest are Node's. */
export class ServerResponse extends EventEmitter {
  statusCode = 200;
  /** Node: unset until the head goes out, then the status code's own text unless given. */
  statusMessage: string | undefined;
  readonly req: { readonly method?: string | null } | undefined;
  /** The connection, `null` before it is assigned and once the response is finished. */
  socket: ServerSocket | null = null;

  readonly writable = true;
  finished = false;
  destroyed = false;
  _closed = false;
  /** The stored head: `writeHead` fixes it, the first body byte or `flushHeaders` sends it. */
  _header: string | null = null;
  readonly writableHighWaterMark: number;
  readonly #rejectBody: boolean;
  #uniqueHeaders: ReadonlySet<string> | undefined;
  /** `null` until a header is set on its own: `writeHead`'s are then not listed, as in Node. */
  #headers: Record<string, HeaderValue> | null = null;
  #head: ResponseInit | undefined;
  #contentLength: number | undefined;
  #sent = false;
  #flushed = false;
  #noBody = false;
  #needDrain = false;
  #scheduled = false;
  #callbacks: WriteCallback[] = [];
  #controller!: ReadableStreamDefaultController<Uint8Array>;
  readonly #body: ReadableStream<Uint8Array>;
  #resolve!: (res: Response | Error) => void;
  readonly #response: Promise<Response | Error>;
  #detach?: (() => void) | undefined;
  // The Request owns the controller that forwards a disconnect after upload EOF.
  #exchange: { req: IncomingMessage; request: Request; socket: ServerSocket } | undefined;

  constructor(req?: { readonly method?: string | null }, options: ServerResponseOptions = {}) {
    super();
    this.req = req;
    this.#noBody = req?.method === 'HEAD';
    this.writableHighWaterMark = options.highWaterMark ?? getDefaultHighWaterMark(false);
    this.#rejectBody = options.rejectNonStandardBodyWrites ?? false;
    this.#body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.#controller = controller;
        },
        pull: () => {
          // A pull also runs on start and when only *some* space opened.
          if (this.#needDrain && this.writableLength === 0) this.#scheduleFlush();
        },
        cancel: this.#disconnect,
      },
      new ByteLengthQueuingStrategy({ highWaterMark: this.#queueSize }),
    );
    this.#response = new Promise((resolve) => {
      this.#resolve = resolve;
    });
    this.once('finish', this.#scheduleClose);
  }

  #disconnect = (): void => {
    this.#reset('client', canceled());
  };

  /** Tie a response to the request it answers and its connection. */
  static tie(
    res: ServerResponse,
    request: Request,
    req: IncomingMessage,
    socket: ServerSocket,
    uniqueHeaders?: ReadonlySet<string>,
  ): void {
    const signal = request.signal;
    res.#exchange = { req, request, socket };
    res.#uniqueHeaders = uniqueHeaders;
    res.socket = socket;
    socket._httpMessage = res;
    ServerSocket.carry(socket, {
      req,
      reset: res.#disconnect,
      answer: (response) => res.#resolve(response),
    });
    req[abortResponse] = (err) =>
      signal.aborted ? res.#disconnect() : res.#reset('request', err ?? undefined);
    const disconnect = (): void => {
      // A parked upload observes the reset at its next read or reply.
      if (req[demand] && !res.#sent) req.once('close', res.#disconnect);
      else res.#disconnect();
    };
    // `resOnFinish`: an unread upload is dumped, the socket is the connection's again.
    const dump = (): void => {
      dumpUnreadRequest(req);
      res.socket = socket._httpMessage = null;
    };
    res.once('finish', dump);
    res.#detach = () => {
      signal.removeEventListener('abort', disconnect);
      req.removeListener('close', res.#disconnect);
      res.removeListener('finish', dump);
      delete req[abortResponse];
      res.#exchange = undefined;
      ServerSocket.release(socket);
    };
    signal.addEventListener('abort', disconnect, { once: true });
    if (signal.aborted) disconnect();
  }

  // A zero Node HWM still needs the empty-queue notification from the web stream.
  get #queueSize(): number {
    return Math.max(1, this.writableHighWaterMark);
  }

  get writableLength(): number {
    if (this.#flushed || this.destroyed) return 0;
    return this.#queueSize - (this.#controller.desiredSize ?? 0);
  }

  get writableNeedDrain(): boolean {
    return !this.finished && !this.destroyed && this.#needDrain;
  }

  get closed(): boolean {
    return this._closed;
  }

  get writableFinished(): boolean {
    return this.#flushed;
  }

  get headersSent(): boolean {
    return this._header !== null;
  }

  get writableEnded(): boolean {
    return this.finished;
  }

  get connection(): ServerSocket | null {
    return this.socket;
  }

  set connection(socket: ServerSocket | null) {
    this.socket = socket;
  }

  /** The connection's idle timeout (`'timeout'` here, on the server and on a request still arriving). */
  setTimeout(msecs: number, callback?: (socket: ServerSocket) => void): this {
    if (callback) this.on('timeout', callback as never);
    if (this.socket) this.socket.setTimeout(msecs);
    else this.once('socket', (socket) => (socket as ServerSocket).setTimeout(msecs));
    return this;
  }

  setHeader(name: string, value: string | string[] | number): this {
    if (this._header) throw headersSentError('set');
    this.#headers ??= {};
    this.#headers[name.toLowerCase()] = value;
    return this;
  }

  /** `_http_outgoing.js` `setHeaders`: a `Headers` or a `Map`; its cookies are set together. */
  setHeaders(headers: Headers | ReadonlyMap<string, string | string[] | number>): this {
    if (this._header) throw headersSentError('set');
    if (!(headers instanceof Map) && !(headers instanceof Headers))
      throw invalidArgType('headers', 'an instance of Headers or Map', headers);
    const cookies: string[] = [];
    for (const [name, value] of headers) {
      if (name === 'set-cookie') cookies.push(...([value].flat() as string[]));
      else this.setHeader(name, value);
    }
    if (cookies.length > 0) this.setHeader('set-cookie', cookies);
    return this;
  }

  getHeader(name: string): HeaderValue | undefined {
    return this.#headers?.[name.toLowerCase()];
  }

  removeHeader(name: string): void {
    if (this._header) throw headersSentError('remove');
    delete this.#headers?.[name.toLowerCase()];
  }

  /**
   * Shallow clone of the outgoing headers as a NULL-prototype object (Node
   * shape — does not inherit `Object.prototype`), keyed by lowercased name and
   * preserving each value's original type. Adding/removing keys on the result
   * does not affect the response; array values (from `appendHeader`) are shared
   * by reference, exactly as in Node's `getHeaders()`.
   */
  getHeaders(): Record<string, HeaderValue> {
    return Object.assign(Object.create(null), this.#headers);
  }

  /** Lowercased outgoing header names, in insertion order. */
  getHeaderNames(): string[] {
    return Object.keys(this.#headers ?? {});
  }

  /** Case-insensitive presence check for an outgoing header. */
  hasHeader(name: string): boolean {
    return name.toLowerCase() in (this.#headers ?? {});
  }

  /**
   * Append a value to an outgoing header (Node `appendHeader`). First write of a
   * name behaves like `setHeader`; a repeat merges into an array, preserving
   * insertion slot. Throws `ERR_HTTP_HEADERS_SENT` once headers are flushed.
   */
  appendHeader(name: string, value: string | string[] | number): this {
    if (this._header) throw headersSentError('append');
    const key = name.toLowerCase();
    const existing = this.#headers?.[key];
    if (!this.#headers || existing === undefined) return this.setHeader(name, value);
    const merged: Array<string | number> = Array.isArray(existing) ? [...existing] : [existing];
    if (Array.isArray(value)) merged.push(...value);
    else merged.push(value);
    this.#headers[key] = merged;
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

  writeHead(status: number, reason?: string | WriteHeadHeaders, headers?: WriteHeadHeaders): this {
    if (this._header) throw headersSentError('write');
    const code = status | 0;
    if (code < 100 || code > 999)
      throw nodeError(
        new RangeError(`Invalid status code: ${status}`),
        'ERR_HTTP_INVALID_STATUS_CODE',
      );
    if (typeof reason === 'string') this.statusMessage = reason;
    else this.statusMessage ||= STATUS_CODES[code] || 'unknown';
    this.statusCode = code;
    const from = headers ?? (typeof reason === 'string' ? undefined : reason);
    const given = headerPairs(from);
    if (!this.#headers) {
      this.#storeHead(given);
      return this;
    }
    // They replace the ones set before; a list keeps its own duplicates.
    const list = Array.isArray(from);
    if (list) for (const [name] of given) this.removeHeader(name);
    for (const [name, value] of given)
      this[list ? 'appendHeader' : 'setHeader'](name, value as string);
    this.#storeHead(Object.entries(this.#headers));
    return this;
  }

  /** `write`, `end` and `flushHeaders` go through it, and so through a wrapped `writeHead`. */
  _implicitHeader(): void {
    this.writeHead(this.statusCode);
  }

  /** `_http_outgoing.js` `_storeHeader` */
  #storeHead(pairs: readonly (readonly [string, HeaderValue])[]): void {
    const headers = new Headers();
    for (const [name, value] of pairs) {
      if (!Array.isArray(value)) headers.append(name, String(value));
      else if (this.#uniqueHeaders?.has(name.toLowerCase())) headers.set(name, value.join('; '));
      else for (const item of value) headers.append(name, String(item));
    }
    // Null-body statuses (RFC 9110: 204/205/304; fetch spec list incl. 1xx): the Response
    // constructor throws on any body, and Node sends none.
    const { statusCode: status } = this;
    this.#noBody ||= status === 204 || status === 205 || status === 304 || status < 200;
    if (!this.#noBody && !headers.has('content-length') && !headers.has('transfer-encoding')) {
      if (this.#contentLength === undefined) headers.set('transfer-encoding', 'chunked');
      else headers.set('content-length', String(this.#contentLength));
    }
    const statusText = this.statusMessage ?? '';
    this.#head = { status, statusText, headers };
    this._header = `HTTP/1.1 ${status} ${statusText}\r\n${[...headers].map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n`;
  }

  flushHeaders(): void {
    if (!this._header) this._implicitHeader();
    this.#sendHead();
  }

  #sendHead(writeCallback?: WriteCallback): void {
    if (this.#sent || this.destroyed) return;
    if (this.#exchange?.request.signal.aborted) {
      if (writeCallback) deferTick(() => writeCallback(connectionReset()));
      this.#disconnect();
      return;
    }
    this.#sent = true;
    this.#resolve(new Response(this.#noBody ? null : this.#body, this.#head));
  }

  /** OutgoingMessage is write-only (`_http_outgoing.js` ServerResponse.pipe). */
  pipe(_dest: unknown): void {
    this.emit(
      'error',
      Object.assign(new Error('Cannot pipe, not readable'), { code: 'ERR_STREAM_CANNOT_PIPE' }),
    );
  }

  write(chunk: Chunk, encodingOrCb?: string | null | WriteCallback, cb?: WriteCallback): boolean {
    const prepared = this.#prepareWrite(false, chunk, encodingOrCb, cb);
    if (!prepared) return false;
    const { bytes, done } = prepared;
    this.#sendHead(done);
    if (this.destroyed) return false;
    if (!bytes) {
      if (done) deferTick(() => done());
      return true;
    }
    if (done) this.#callbacks.push(done);
    this.#enqueue(bytes);
    if (done && !this.#needDrain) this.#scheduleFlush();
    return !this.#needDrain;
  }

  #enqueue(bytes: Uint8Array): void {
    if (this.#exchange) ServerSocket.activity(this.#exchange.socket);
    // A pending read takes a chunk directly, bypassing the web queue. Node still
    // counts that write before reporting success, then drains asynchronously.
    if (this.writableLength + bytes.byteLength >= this.writableHighWaterMark)
      this.#needDrain = true;
    if (bytes.byteLength) this.#controller.enqueue(bytes);
    if (this.#needDrain && this.writableLength === 0) this.#scheduleFlush();
  }

  #scheduleFlush(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    deferTick(() => {
      this.#scheduled = false;
      if (this.destroyed && !this.#flushed) return;
      if (this.#needDrain && this.writableLength !== 0) return;
      const callbacks = this.#callbacks;
      this.#callbacks = [];
      const drain = this.writableNeedDrain;
      this.#needDrain = false;
      const finish = this.finished;
      if (finish && !this.#flushed) this.#finishBody();
      // A drain listener may write the next batch or end the response.
      if (drain) this.emit('drain');
      for (const callback of callbacks) callback(null);
      if (finish) this.emit('finish');
    });
  }

  #finishBody(): void {
    this.#flushed = true;
    this.#controller.close();
  }

  #writeError(done?: WriteCallback): void {
    const error = this.finished
      ? Object.assign(new Error('write after end'), { code: 'ERR_STREAM_WRITE_AFTER_END' })
      : writeDestroyed();
    deferTick(() => {
      done?.(error);
      if (!this.destroyed) this.emit('error', error);
    });
  }

  // _http_outgoing.write_: reject invalid chunks before stream errors, and
  // refuse terminal writes before touching the encoding or copying bytes.
  #prepareWrite(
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
    if (ending && this.finished) {
      if (chunk) {
        if (!this.destroyed) this.#writeError(done);
      } else if (done && !this.#flushed) this.once('finish', done as () => void);
      else if (done)
        done(
          Object.assign(new Error('Cannot call end after a stream was finished'), {
            code: 'ERR_STREAM_ALREADY_FINISHED',
          }),
        );
      return;
    }
    if (ending && !chunk) {
      this.#contentLength = 0;
      if (!this._header) this._implicitHeader();
      return { done, bytes: undefined };
    }
    if (chunk === null) {
      throw Object.assign(new TypeError('May not write null values to stream'), {
        code: 'ERR_STREAM_NULL_VALUES',
      });
    }
    if (typeof chunk !== 'string' && !isUint8Array(chunk)) {
      throw invalidArgType('chunk', 'of type string or an instance of Buffer or Uint8Array', chunk);
    }
    if (this.finished || this.destroyed) {
      if (!ending) this.#writeError(done);
      return;
    }
    // Writable passes the internal 'buffer' encoding for decoded byte chunks.
    const enc = !encoding || encoding === 'buffer' ? 'utf8' : normalizeEncoding(encoding);
    // The guest may reuse its buffer at the callback, before the reader catches up.
    const bytes =
      this.#noBody || !enc
        ? undefined
        : typeof chunk === 'string'
          ? unpooledFromString(chunk, enc)
          : unpooledCopy(chunk);
    if (!this._header) {
      if (ending) this.#contentLength = bytes?.byteLength;
      this._implicitHeader();
    }
    if (this.#noBody) {
      if (this.#rejectBody)
        throw nodeError(
          new Error('Adding content for this request method or response status is not allowed.'),
          'ERR_HTTP_BODY_NOT_ALLOWED',
        );
      return { done, bytes: undefined };
    }
    if (enc === undefined) throw unknownEncodingError(encoding);
    return { done, bytes };
  }

  end(
    chunkOrCb?: Chunk | null | WriteCallback,
    encodingOrCb?: string | null | WriteCallback,
    cb?: WriteCallback,
  ): this {
    const prepared = this.#prepareWrite(true, chunkOrCb, encodingOrCb, cb);
    if (this.destroyed) {
      this.finished = true;
      return this;
    }
    if (!prepared) return this;
    const { bytes, done } = prepared;
    this.#sendHead();
    this.finished = true;
    if (this.destroyed) return this;
    if (done) this.once('finish', done as () => void);
    if (bytes && !this.#noBody) this.#enqueue(bytes);
    // Like an uncorked socket that accepted the complete body, finish the
    // writable side now. Its callbacks and events still run on the next tick.
    if (!this.#needDrain) this.#finishBody();
    this.#scheduleFlush();
    return this;
  }

  destroy(error?: Error): this {
    this.#reset('response', error);
    return this;
  }

  // On explicit server destroy, close the initiating side first.
  #reset(from: 'request' | 'response' | 'client', error?: Error): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.#flushed) return;
    this.removeListener('finish', this.#scheduleClose);
    const reset = connectionReset();
    this.#resolve(reset);
    this.#controller.error(reset);
    const callbacks = this.#callbacks;
    this.#callbacks = [];
    deferTick(() => {
      // A refused write in the server's destroy turn still calls back before close.
      if (from !== 'client') this.#scheduleClose();
      const req = this.#exchange?.req;
      if (from !== 'request' && req && !req.readableEnded) req.destroy(responseAbortedError());
      for (const callback of callbacks) callback(error ?? writeDestroyed());
    });
    if (from === 'client') this.#scheduleClose();
  }

  #scheduleClose(): void {
    const schedule = this.#flushed ? responseTick : deferTick;
    schedule(() => {
      if (this._closed) return;
      this.#detach?.();
      this.#detach = undefined;
      this.destroyed = this._closed = true;
      this.emit('close');
    });
  }

  /** The reply, once its head is sent. */
  static async toResponse(res: ServerResponse): Promise<Response> {
    if (res.destroyed && !res.#flushed) throw connectionReset();
    const response = await res.#response;
    if (response instanceof Error) throw response;
    return response;
  }
}

/** `writeHead` headers: an object, a flat `[name, value, …]` list or a list of pairs. */
function headerPairs(headers: WriteHeadHeaders | undefined): [string, HeaderValue][] {
  if (!Array.isArray(headers)) return Object.entries(headers ?? {}).filter(([name]) => name);
  if (Array.isArray(headers[0])) return headers as [string, HeaderValue][];
  if (headers.length % 2 !== 0) throw invalidArgValue("argument 'headers' is invalid", headers);
  const pairs: [string, HeaderValue][] = [];
  for (let n = 0; n < headers.length; n += 2) pairs.push([headers[n] as string, headers[n + 1]!]);
  return pairs;
}

export function connectionReset(): Error {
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
