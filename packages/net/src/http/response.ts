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
import { asyncContext, bindFrame, isUint8Array, runInFrame } from '@riftydev/io/internal';
import {
  type OutgoingHeaderValue,
  OutgoingHeaders,
  headersSent,
  invalidArgType,
  invalidArgValue,
  nodeError,
  validateName,
  validateReason,
  validateValue,
} from './client-headers.ts';
import { responseTick } from './client-socket.ts';
import { type IncomingMessage, dumpUnreadRequest, responseAbortedError } from './request.ts';
import { ServerSocket } from './server-socket.ts';
import { STATUS_CODES } from './status-codes.ts';
import { WebSocketUpgradeSocket } from './upgrade-socket.ts';

type WriteCallback = (err?: Error | null) => void;
type Chunk = Uint8Array | string;

type HeaderValue = OutgoingHeaderValue;
type WriteHeadHeaders = Record<string, HeaderValue | undefined> | readonly HeaderValue[];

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
  readonly #headers = new OutgoingHeaders();
  /** Automatic framing the program took out (`_removedContLen`, `_removedTE`). */
  readonly #removed = new Set<string>();
  #head: ResponseInit | undefined;
  #contentLength: number | undefined;
  /** Its `Content-Length`; without one only `end` ends the body. */
  #length = Number.POSITIVE_INFINITY;
  /** Bytes of the body the program gave. */
  #given = 0;
  /** The client has the end of the body. */
  #ended = false;
  #sent = false;
  /** `flushHeaders` puts the head on the wire at once; the first write goes at the end of its turn. */
  #headOut = false;
  /** The async context of `end()`: Node ends the exchange in it, and tells the server's `'close'`. */
  #endFrame: typeof asyncContext.c = null;
  #flushed = false;
  #noBody = false;
  #needDrain = false;
  #scheduled = false;
  #callbacks: { run: WriteCallback }[] = [];
  /** Those of this turn's writes; Node corks the socket from the first one to the turn's end. */
  #turn: { run: WriteCallback }[] | undefined;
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
        cancel: () => {
          if (this.#exchange) this.#exchange.socket.destroy();
          else this.#reset(canceled());
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: this.#queueSize }),
    );
    this.#response = new Promise((resolve) => {
      this.#resolve = resolve;
    });
    this.once('finish', this.#scheduleClose);
  }

  /** Tie a response to the request it answers and its connection. */
  static tie(
    res: ServerResponse,
    request: Request,
    req: IncomingMessage,
    socket: ServerSocket,
    uniqueHeaders?: ReadonlySet<string>,
  ): void {
    const { signal } = request;
    res.#exchange = { req, request, socket };
    res.#uniqueHeaders = uniqueHeaders;
    res.socket = socket;
    socket._httpMessage = res;
    ServerSocket.carry(socket, {
      req,
      signal,
      sent: () => res.#sent,
      unended: () => res.#ended && !res.#noBody && !res.finished,
      reset: () => res.#reset(),
      answer: (response) => res.#resolve(response),
    });
    // `resOnFinish`: an unread upload is dumped, the socket is the connection's again.
    const dump = (): void => {
      dumpUnreadRequest(req);
      res.socket = socket._httpMessage = null;
    };
    res.once('finish', dump);
    res.#detach = () => {
      res.removeListener('finish', dump);
      res.#exchange = undefined;
      ServerSocket.release(socket);
    };
    res.emit('socket', socket);
  }

  // A zero Node HWM still needs the empty-queue notification from the web stream.
  get #queueSize(): number {
    return Math.max(1, this.writableHighWaterMark);
  }

  get writableLength(): number {
    if (this.#ended || this.destroyed) return 0;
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

  /**
   * `_http_server.js` `assignSocket`, for a refused upgrade answered as a request
   * (`@fastify/websocket`): the socket takes the head in place of its handshake.
   */
  assignSocket(socket: WebSocketUpgradeSocket): void {
    if (!(socket instanceof WebSocketUpgradeSocket))
      throw new NotImplementedError(
        'http.ServerResponse.assignSocket',
        'a response is written to its own connection or to an upgrade socket only',
      );
    this.socket = socket as never;
    Object.assign(socket, { _httpMessage: this });
    socket.once('close', () => {
      if (Object.is(this.socket, socket)) this.#reset();
    });
    this.emit('socket', socket);
    void this.#response.then((response) => {
      if (!(response instanceof Error) && !socket.destroyed) socket.write(this._header);
    });
  }

  detachSocket(socket: object): void {
    Object.assign(socket, { _httpMessage: null });
    this.socket = null;
  }

  /** The connection's idle timeout (`'timeout'` here, on the server and on a request still arriving). */
  setTimeout(msecs: number, callback?: (socket: ServerSocket) => void): this {
    if (callback) this.on('timeout', callback as never);
    if (this.socket) this.socket.setTimeout(msecs);
    else this.once('socket', (socket) => (socket as ServerSocket).setTimeout(msecs));
    return this;
  }

  setHeader(name: string, value: string | string[] | number): this {
    this.#headers.set(name, value);
    return this;
  }

  /** `_http_outgoing.js` `setHeaders`: a `Headers` or a `Map`; its cookies are set together. */
  setHeaders(headers: Headers | ReadonlyMap<string, string | string[] | number>): this {
    this.#headers.setAll(headers);
    return this;
  }

  getHeader(name: string): HeaderValue | undefined {
    return this.#headers.get(name);
  }

  removeHeader(name: string): void {
    this.#headers.remove(name);
    this.#removed.add(name.toLowerCase());
  }

  /** Null-prototype copy, as in Node; array values are shared by reference. */
  getHeaders(): Record<string, HeaderValue> {
    return this.#headers.toObject();
  }

  /** Lowercased outgoing header names, in insertion order. */
  getHeaderNames(): string[] {
    return this.#headers.names();
  }

  getRawHeaderNames(): string[] {
    return this.#headers.rawNames();
  }

  hasHeader(name: string): boolean {
    return this.#headers.has(name);
  }

  appendHeader(name: string, value: string | string[] | number): this {
    this.#headers.append(name, value);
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
    reason?: string | boolean | WriteHeadHeaders | null,
    headers?: WriteHeadHeaders | null,
  ): this {
    if (this._header) throw headersSent('write');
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
    if (!this.#headers.used) {
      validateReason(this.statusMessage ?? '');
      this.#storeHead(headerPairs(from), true);
      return this;
    }
    // They replace the ones set before; a list keeps its own duplicates.
    if (Array.isArray(from)) {
      const list = flatList(from);
      for (let n = 0; n < list.length; n += 2) this.removeHeader(list[n] as string);
      for (let n = 0; n < list.length; n += 2)
        if (list[n]) this.appendHeader(list[n] as string, list[n + 1] as string);
    } else {
      const given = (from || {}) as Record<string, string>;
      for (const name of Object.keys(given)) if (name) this.setHeader(name, given[name]!);
    }
    this.#storeHead(Object.entries(this.getHeaders()));
    return this;
  }

  /** `write`, `end` and `flushHeaders` go through it, and so through a wrapped `writeHead`. */
  _implicitHeader(): void {
    this.writeHead(this.statusCode);
  }

  /** `_http_outgoing.js` `_storeHeader`; `validate`: no `setHeader` has checked them. */
  #storeHead(pairs: readonly (readonly [string, HeaderValue])[], validate = false): void {
    const statusText = this.statusMessage ?? '';
    validateReason(statusText);
    const headers = new Headers();
    for (const [name, value] of pairs) {
      if (validate) validateName(name);
      let lines: readonly unknown[] = [value];
      if (Array.isArray(value)) {
        const key = name.toLowerCase();
        const one = this.#uniqueHeaders?.has(key) || (key === 'cookie' && value.length > 1);
        lines = one ? [value.join('; ')] : value;
      }
      for (const line of lines) {
        if (validate) validateValue(name, line);
        headers.append(name, String(line));
      }
    }
    // Null-body statuses (RFC 9110: 204/205/304; fetch spec list incl. 1xx): the Response
    // constructor throws on any body, and Node sends none.
    const { statusCode: status } = this;
    this.#noBody ||= status === 204 || status === 205 || status === 304 || status < 200;
    if (!this.#noBody && !headers.has('content-length') && !headers.has('transfer-encoding')) {
      if (this.#contentLength !== undefined && !this.#removed.has('content-length'))
        headers.set('content-length', String(this.#contentLength));
      else if (!this.#removed.has('transfer-encoding')) headers.set('transfer-encoding', 'chunked');
    }
    if (this.#noBody) this.#length = 0;
    else if (headers.has('content-length')) this.#length = Number(headers.get('content-length'));
    this.#head = { status, statusText, headers };
    this._header = `HTTP/1.1 ${status} ${statusText}\r\n${[...headers].map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n`;
    this.#headers.sent = true;
  }

  flushHeaders(): void {
    if (!this._header) this._implicitHeader();
    this.#headOut ||= !this.#sent;
    this.#sendHead();
  }

  /** The program destroyed the connection: nothing goes out, `'close'` is on its way. */
  get #cut(): boolean {
    return this.#exchange?.socket.destroyed ?? false;
  }

  #sendHead(writeCallback?: WriteCallback): void {
    if (this.#sent || this.destroyed || this.#cut) return;
    if (this.#exchange) {
      const { request, socket } = this.#exchange;
      if (request.signal.aborted) {
        if (writeCallback) deferTick(() => writeCallback(connectionReset()));
        socket.destroy();
        return;
      }
      ServerSocket.activity(socket);
    }
    this.#sent = true;
    this.#resolve(new Response(this.#noBody ? null : this.#body, this.#head));
    this.#give(0);
  }

  /** The program gave `bytes` of the body; with the last its `Content-Length` says the client has all. */
  #give(bytes: number): void {
    this.#given += bytes;
    if (!(this.#given >= this.#length)) return;
    if (this.#exchange) ServerSocket.answered(this.#exchange.socket, this.#endFrame);
    // A closed stream pulls no more: `'drain'` comes first.
    if (!this.#needDrain) this.#endBody();
  }

  #endBody(): void {
    if (!this.#ended) this.#controller.close();
    this.#ended = true;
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
    if (this.destroyed || this.#cut) return false;
    if (!bytes) {
      if (done) deferTick(() => done());
      return true;
    }
    if (!this.#turn && asyncContext.active) this.#openTurn();
    if (done) {
      const pending = { run: done };
      this.#callbacks.push(pending);
      this.#turn?.push(pending);
    }
    this.#enqueue(bytes);
    if (done && !this.#needDrain) this.#scheduleFlush();
    return !this.#needDrain;
  }

  /** A turn's writes leave at its end in the first one's context, or in that of an `end()` before it. */
  #openTurn(): void {
    const turn: { run: WriteCallback }[] = [];
    this.#turn = turn;
    deferTick(() => {
      this.#turn = undefined;
      if (this.finished || this.destroyed) return;
      for (const pending of turn) pending.run = bindFrame(pending.run);
    });
  }

  #enqueue(bytes: Uint8Array): void {
    if (this.#exchange) ServerSocket.activity(this.#exchange.socket);
    // A pending read takes a chunk directly, bypassing the web queue. Node still
    // counts that write before reporting success, then drains asynchronously.
    const full = this.writableLength + bytes.byteLength >= this.writableHighWaterMark;
    const blocked = full && !this.#needDrain;
    this.#needDrain ||= full;
    if (bytes.byteLength && !this.#ended) this.#controller.enqueue(bytes);
    if (this.#needDrain && this.writableLength === 0) this.#scheduleFlush();
    this.#give(bytes.byteLength);
    if (blocked && this.#exchange)
      ServerSocket.blocked(this.#exchange.socket, () => this.#given - this.writableLength);
  }

  #scheduleFlush(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    deferTick(() => {
      this.#scheduled = false;
      // What an earlier write gave leaves with the end: its callback runs there too.
      if (this.finished) runInFrame(this.#endFrame, this.#flush, this, []);
      else this.#flush();
    });
  }

  #flush(): void {
    if ((this.destroyed || this.#cut) && !this.#flushed) return;
    if (this.#needDrain && this.writableLength !== 0) return;
    const callbacks = this.#callbacks;
    this.#callbacks = [];
    const drain = this.writableNeedDrain;
    this.#needDrain = false;
    if (this.#exchange) ServerSocket.blocked(this.#exchange.socket);
    const finish = this.finished;
    if (finish && !this.#flushed) this.#finishBody();
    else if (this.#given >= this.#length) this.#endBody();
    // A drain listener may write the next batch or end the response.
    if (drain) this.emit('drain');
    for (const { run } of callbacks) run(null);
    if (finish) this.emit('finish');
  }

  #finishBody(): void {
    this.#flushed = true;
    this.#endBody();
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
      // Node sends a 205's body; a fetch Response cannot carry it.
      if (this.#rejectBody && this.statusCode !== 205)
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
    this.#endFrame = asyncContext.c;
    this.#sendHead();
    this.finished = true;
    if (this.destroyed || this.#cut) return this;
    if (done) this.once('finish', done as () => void);
    if (bytes && !this.#noBody) this.#enqueue(bytes);
    // Like an uncorked socket that accepted the complete body, finish the
    // writable side now. Its callbacks and events still run on the next tick.
    if (!this.#needDrain) this.#finishBody();
    // Node's kernel takes what the client has not read yet.
    else if (this.#exchange) ServerSocket.answered(this.#exchange.socket, this.#endFrame);
    this.#scheduleFlush();
    return this;
  }

  /** `OutgoingMessage#destroy`: the connection's end, with the error; the rest comes from it. */
  destroy(error?: Error): this {
    if (this.destroyed) return this;
    this.destroyed = true;
    if (this.socket) this.socket.destroy(error);
    else if (!this.#exchange) this.#reset(error);
    return this;
  }

  /** The connection is gone. A body that is out keeps its `'finish'` and the close after it. */
  #reset(cause?: Error): void {
    const { request, socket } = this.#exchange ?? {};
    const left = request?.signal.aborted ? canceled() : undefined;
    const error = cause ?? left ?? socket?._writableState.errored;
    this.destroyed = true;
    if (this.#flushed) return;
    this.removeListener('finish', this.#scheduleClose);
    const reset = connectionReset();
    this.#resolve(reset);
    this.#controller.error(reset);
    const callbacks = this.#callbacks;
    this.#callbacks = [];
    deferTick(() => {
      const req = this.#exchange?.req;
      if (req && !req.readableEnded) req.destroy(responseAbortedError());
      for (const { run } of callbacks) run(error ?? writeDestroyed());
      // Without a connection a write refused in the turn of `destroy` calls back first.
      if (!socket) this.#scheduleClose();
    });
    if (socket) this.#scheduleClose();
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
    const lost = (): boolean => !res.#flushed && !(res.#headOut && res.#sent);
    if (res.destroyed && lost()) throw connectionReset();
    const response = await res.#response;
    if (response instanceof Error) throw response;
    if (res.#sent && res.#cut && lost()) throw connectionReset();
    return response;
  }
}

/** `writeHead` headers: an object, a flat `[name, value, …]` list or a list of pairs. */
function headerPairs(
  headers: WriteHeadHeaders | boolean | null | undefined,
): [string, HeaderValue][] {
  if (!Array.isArray(headers)) return Object.entries(headers || {}) as [string, HeaderValue][];
  if (Array.isArray(headers[0])) return headers as [string, HeaderValue][];
  const list = flatList(headers);
  const pairs: [string, HeaderValue][] = [];
  for (let n = 0; n < list.length; n += 2) pairs.push([list[n] as string, list[n + 1]!]);
  return pairs;
}

function flatList(headers: readonly HeaderValue[]): readonly HeaderValue[] {
  if (headers.length % 2 !== 0) throw invalidArgValue("argument 'headers' is invalid", headers);
  return headers;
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
