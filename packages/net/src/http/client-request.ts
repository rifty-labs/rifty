/**
 * ClientRequest owns outgoing headers, body and cancellation. The assigned
 * socket drives teardown in client-connection.ts. Fetch limits TCP tuning
 * (ADR-0181 D3). See net/http-objects-stream-lifecycle for stream gaps.
 */
import {
  Buffer,
  type CarriedCall,
  type CarriedRequest,
  EventEmitter,
  NotImplementedError,
  type OwnSocketExchange,
  deferTask,
  deferTick,
  isLoopbackHost,
  rootStreamTick,
} from '@riftydev/io';
import { asyncContext, runInFrame } from '@riftydev/io/internal';
import { startRequest } from './agent-connect.ts';
import type { AgentInstance as Agent } from './agent.ts';
import {
  SocketWrites,
  failWithoutExchange,
  kAgentTimeout,
  kError,
  listenSignal,
  listenSocketTimeout,
  onInformation,
  onSocket,
  parserOnIncomingClient,
  responseComplete,
  socketErrorListener,
  transportExchange,
} from './client-connection.ts';
import {
  type OutgoingHeaderValue,
  OutgoingHeaders,
  checkParserOptions,
  headersSent,
  rawHeaderPairs,
  requestMethod,
  sends,
  snapshot,
  streamAlreadyFinishedError,
  streamDestroyedError,
  streamWriteAfterEndError,
} from './client-headers.ts';
import {
  ClientSocket,
  TlsExchange,
  assertKeepAlive,
  assertNoDelay,
  closedByPeer,
  loopTask,
  socketRefusal,
  systemCause,
  timerDuration,
} from './client-socket.ts';
import {
  type ClientRequestInit,
  type ClientTransport,
  type TransportResult,
  chunkBytes,
  connectionUrl,
  keepsAlive,
} from './client-transport.ts';
import {
  HeldWrites,
  type RequestOutput,
  type Told,
  framing,
  hasBody,
  sendsChunks,
} from './held-writes.ts';
import { OutgoingMessage, kUniqueHeaders, parseUniqueHeadersOption } from './node-messages.ts';
import { httpParser } from './own-socket.ts';
import { rewriteForProxiedHttp } from './proxy-config.ts';
import { RequestBody } from './request-body.ts';
import { IncomingMessageFromFetch } from './request.ts';
import { Socket } from './socket.ts';
import { carriesBytes } from './their-socket.ts';

type WriteCallback = (err?: Error | null) => void;
type Chunk = Uint8Array | string;

export class ClientRequest extends EventEmitter {
  readonly method: string;
  /** Agents may rewrite the target until headers are rendered. */
  path: string;
  readonly host: string;
  readonly protocol: string;
  readonly socketPath: unknown;
  /** Each request gets a fresh transport view; none is reused. */
  reusedSocket = false;
  /** Own only when a constructed Agent carries the request. */
  declare agent: Agent | undefined;
  aborted = false;
  destroyed = false;
  /** `end()` was called. */
  finished = false;
  socket: ClientSocket | null = null;
  res: IncomingMessageFromFetch | null = null;
  /** Node: the connection stays for the agent's next request. */
  shouldKeepAlive: boolean;
  /** The response ended. */
  _ended = false;
  _closed = false;
  timeoutCb: (() => void) | null = null;
  /** Writes not yet handed to the socket (their callbacks; the bytes are in the body stream). */
  outputData: { readonly callback: Told }[] = [];
  /** Own only when the `timeout` option was given, as in Node. */
  declare timeout: number;
  // Set in the constructor: a computed field key is a side effect to a bundler, which then keeps
  // this class (and `@riftydev/io` under it) in every bundle importing `@riftydev/net`.
  declare [kError]: Error | undefined;
  declare readonly [kAgentTimeout]: number;

  readonly #url: string;
  /** Method and path as rendered: both can change after. */
  #line: readonly [method: string, path: string] = ['', ''];
  readonly #removed = new Set<string>();
  readonly #unique: ReturnType<typeof parseUniqueHeadersOption>;
  readonly #options: Readonly<Record<string, unknown>>;
  readonly #transport: ClientTransport;
  /** The transport exchange minted for this request (an agent's `createSocket`). */
  #minted: ClientSocket | null = null;
  /** The connection the agent created speaks TLS: the transport's scheme (not the URL's). */
  #tls = false;
  readonly #headers = new OutgoingHeaders();
  #wire: [string, string][] | null = null;
  #header: string | null = null;
  /** Written while corked: Node's `_headerSent`, with `#sent`. */
  #wrote = false;
  /** Node's `_contentLength`: the whole body, given to `end()` before the head was rendered. */
  #length: number | undefined;
  /** The `Content-Length` of a head the program cleared: Node's message still has it. */
  #told: number | undefined;
  #framing: [string, string][] = [];
  /** The head for Node's own rendering, on a socket of the program's. */
  #head!: ReturnType<CarriedRequest['head']>;
  /** What it was called with before it had a socket. */
  #calls: CarriedCall[] | null = [];
  /** The first of `#calls` the platform's exchange cannot do. */
  #refusal: Error | undefined;
  /** Its exchange over a socket of the program's own. */
  #own: (OwnSocketExchange & { _header?: unknown }) | null = null;
  /** `#own` goes over the platform's socket to a host outside: fetch owns that connection. */
  #outside = false;
  #sent = false;
  /** Its response's events run in the async context the request was made in, whoever ends it. */
  #frame = asyncContext.c;
  readonly #writes = new SocketWrites();
  /** Node `outputSize`: what `outputData` held until `_flush`; the close's drop leaves it. */
  #outputHeld = false;
  readonly #body = new RequestBody(this);
  /** Written while corked. */
  readonly #held = new HeldWrites();

  constructor(
    init: ClientRequestInit,
    transport: ClientTransport,
    cb?: (res: IncomingMessageFromFetch) => void,
  ) {
    super();
    this[kError] = undefined;
    this.method = requestMethod(init.method);
    this.path = init.path;
    this.#options = init.agent.options;
    checkParserOptions(this.#options);
    // Its trailers' rule too, read by Node's own statements.
    this.#unique = parseUniqueHeadersOption(this.#options.uniqueHeaders);
    (this as Record<symbol, unknown>)[kUniqueHeaders] = this.#unique;
    if (this.#options.setDefaultHeaders === false)
      for (const name of ['connection', 'content-length', 'transfer-encoding'])
        this.#removed.add(name);
    this.host = init.host;
    this.protocol = init.protocol;
    this.socketPath = this.#options.socketPath;
    this.#url = init.url;
    this.#transport = transport;
    const agent = init.agent.agent;
    this.agent = agent;
    // `_http_client.js:341`: a socket the agent will never reuse is closed after the exchange.
    this.shouldKeepAlive = !agent || Boolean(agent.keepAlive) || Number.isFinite(agent.maxSockets);
    this[kAgentTimeout] = (agent?.options?.timeout as number) || 0;
    if (init.timeout !== undefined) this.timeout = timerDuration(init.timeout, 'timeout');
    if (cb) this.once('response', cb as (...args: unknown[]) => void);
    if (Array.isArray(init.headers)) {
      // Node renders array (raw-pair) headers at once: sent, none to introspect, no Host added.
      rewriteForProxiedHttp(this, init.agent.options);
      this.#calls?.push(['_implicitHeader']);
      const raw = rawHeaderPairs(init.headers, this.#unique);
      const keeps = raw.some(
        ([name, value]) => /^connection$/i.test(name) && !/(?:^|\W)close(?:$|\W)/i.test(value),
      );
      // `matchHeader`: before the agent has the request, it may say otherwise.
      if (keeps) this.shouldKeepAlive = true;
      this.#render(raw, init.headers);
    } else {
      const headers = init.headers as Record<string, unknown> | null | undefined;
      if (headers) for (const key of Object.keys(headers)) this.#headers.set(key, headers[key]);
      if (init.hostHeader !== undefined && !this.#headers.get('host')) {
        this.#headers.set('Host', init.hostHeader);
      }
      if (init.auth && !this.#headers.get('authorization')) {
        this.#headers.set(
          'Authorization',
          `Basic ${Buffer.from(init.auth as string).toString('base64')}`,
        );
      }
      rewriteForProxiedHttp(this, init.agent.options);
    }
    // Node: `if (options.signal)`: a falsy signal is none.
    if (init.signal) listenSignal(this, init.signal);
    const { host, port } = init.agent.options as { host: string; port: number };
    transportExchange.set(this, {
      readEnv: init.readEnv,
      protocol: init.protocol,
      host,
      port: Number(port),
      socketError: (socket) => this.#socketError(socket),
      mint: (t, refusal, tls) => this.#mint(t, refusal, tls),
    });
    startRequest(this, agent, init.agent.options);
    // Node: a head with `Expect` goes out at once, its body when the answer has come. After the agent, which may add to it.
    if (sends(this.#wire, this.#headers, 'expect')) {
      this.#renderHeaders();
      if (!this.#own) this.#sendHead();
    }
    // `:434`, after a head of the constructor.
    if (!agent) this.shouldKeepAlive = false;
  }

  /** Bind exactly one transport exchange, from base creation or a direct socket. */
  #mint(
    timeout: number | undefined,
    given: Error | undefined,
    tls: boolean,
    supplied?: ClientSocket,
  ) {
    const refusal = given ?? this.#refusal;
    if (this.#minted !== null) {
      throw new NotImplementedError(
        'http.Agent.createConnection',
        'a request rides one transport exchange; the agent asked for a second',
      );
    }
    const socket = supplied ?? (tls ? new TlsExchange() : new ClientSocket());
    socket.onWritableEnd(() => this.#endBody());
    const gone = () => {
      this.#body.fail();
      if (this.socket) this.#held.fail(this[kError] ?? streamDestroyedError('write'));
    };
    socket.signal.addEventListener('abort', gone, { once: true });
    this.#minted = socket;
    this.#tls = tls;
    // A refused exchange returned unused before assignment cannot be kept alive.
    if (refusal) socket.once('free', () => socket.destroy());
    else if (timeout) socket.setTimeout(timeout);
    return { socket, refusal };
  }

  /** A connection to the server the request names, unused: its exchange goes there without bytes, bar an upgrade. */
  #reaches(socket: unknown): boolean {
    if (this.#minted || !(socket instanceof Socket && socket.free)) return false;
    const local = this.protocol === 'http:' && isLoopbackHost(this.host);
    return socket.minted || (local && !sends(this.#wire, this.#headers, 'upgrade'));
  }

  /** The program gave a socket the platform did not open for this request. */
  #isOwn(socket: unknown): socket is EventEmitter & { destroy(): void } {
    // One wrapped around the platform's exchange has no bytes to carry.
    return !this.#own && !this.#minted && carriesBytes(socket) && !this.#reaches(socket);
  }

  #socketError(socket: unknown): Error | undefined {
    if (this.#isOwn(socket) || this.#reaches(socket)) return;
    if (this.#own) return socketRefusal('onSocket', 'the request has its socket');
    if (socket && socket === this.#minted) return;
    if (socket instanceof ClientSocket && !this.#minted)
      return socket.assignmentError(transportExchange.get(this)!);
    return socketRefusal('onSocket', 'expected an unused socket for this request');
  }

  /** `_http_client.js:968`: accept a direct connection once, at assignment. */
  onSocket(socket: unknown, err?: unknown): void {
    if (!err) {
      if (socket instanceof Socket && socket === this.#minted) return;
      if (socket instanceof Socket && socket.unasked)
        return void socket.unasked(this, socketErrorListener);
      if (this.#isOwn(socket)) return void this.#carry(socket);
      const refusal = this.#socketError(socket);
      if (refusal) return void this.onSocket(undefined, refusal);
      if (socket instanceof ClientSocket && !this.#minted) {
        const given = this.#mint(undefined, undefined, 'secureConnecting' in socket, socket);
        return void onSocket(this, socket, given.refusal);
      }
      return void onSocket(this, socket as ClientSocket);
    }
    if (socket instanceof ClientSocket) return void onSocket(this, socket, err as Error);
    failWithoutExchange(this, socket, err);
  }

  #carry(socket: EventEmitter & { destroy(): void }): void {
    this.#outside = socket instanceof Socket && socket.outside;
    try {
      if (this.#outside && this.#refusal) throw this.#refusal;
      this.#own = httpParser().carry(
        {
          request: this,
          options: this.#options,
          removed: this.#removed,
          head: () => {
            if (this.#wire === null) this._implicitHeader();
            return this.#head;
          },
        },
        socket,
        this.#calls ?? [],
      );
      // Cleared after it went out: the calls told it again.
      if (!this.#header) this.#own._header = this.#header;
    } catch (error) {
      socket.destroy();
      this.onSocket(undefined, error);
    }
    // The parser has its context.
    this.#calls = this.#frame = null;
    this.#body.drop();
  }

  /** Node's: the head as rendered, else falsy (`null` at first). Over the program's own socket Node's message has it. */
  get _header(): unknown {
    return this.#own ? this.#own._header : this.#header;
  }

  /** Cleared, the next render takes the headers as they are then (http-cookie-agent after a raw array). */
  set _header(value: unknown) {
    if (value)
      throw new NotImplementedError(
        'http.ClientRequest._header',
        'a head of the program’s own: rifty renders the request head into the transport',
      );
    this.#header = value as null;
    this.#headers.sent = false;
    if (this.#own) this.#own._header = value;
    // Gone out (Node: in `outputData`): the head stays, a second render refuses.
    else if (this.#sent || this.#wrote) return;
    // `matchHeader`: the length the first render read stays.
    if (this.#body.length >= 0) this.#told = this.#body.length;
    this.#wire = null;
    // By index: a program may have replaced `Array.prototype` members.
    const calls = this.#calls;
    if (!calls) return;
    const kept: CarriedCall[] = [];
    for (let i = 0; i < calls.length; i++)
      if (calls[i]![0] !== '_implicitHeader') kept[kept.length] = calls[i]!;
    this.#calls = kept;
  }

  /** An agent may put its own in place, to add a header last. A proxy's renders a second time, for an `outputData` rifty has not. */
  _implicitHeader(): void {
    // `_http_client.js:493`
    if (this._header) throw headersSent('render');
    this.#calls?.push(['_implicitHeader']);
    if (this.#wire !== null)
      throw new NotImplementedError(
        'http.ClientRequest._implicitHeader',
        'rifty renders the request head into the transport, not a `_header` string the agent can rewrite',
      );
    this.#render(this.#headers.wire(this.#unique), this.#headers.given());
    this.#own?._implicitHeader();
  }

  #render(wire: [string, string][], given: unknown): void {
    this.#line = [this.method, String(this.path)];
    this.#wire = this.#withConnection(wire);
    this.#framing = framing(wire, this.method, this.#removed, this.#length ?? this.#told);
    this.#held.chunked = sendsChunks(wire, this.method);
    this.#body.length = Number(wire.find(([name]) => /^content-length$/i.test(name))?.[1]);
    this.#head = [
      `${this.#line[0]} ${this.#line[1]} HTTP/1.1\r\n`,
      // Its message on a socket of the program's own did not see the head that told the length.
      this.#told === undefined ? snapshot(given) : [...this.#wire, ...this.#framing],
      this.shouldKeepAlive,
    ];
    // Loops, not `join`: a program may have replaced `Array.prototype` members.
    let text = this.#head[0];
    for (const pairs of [this.#wire, this.#framing])
      for (const [name, value] of pairs) text += `${name}: ${value}\r\n`;
    this.#header = `${text}\r\n`;
    this.#headers.sent = true;
  }

  get headersSent(): boolean {
    return this.#headers.sent;
  }

  get connection(): ClientSocket | null {
    return this.socket;
  }

  writable = true;

  /** Node: ended, and everything written is with the socket. */
  get writableFinished(): boolean {
    if (this.#own) return this.#own.writableFinished;
    return this.finished && !this.#outputHeld && !this.#writes.held;
  }

  setHeader(name: string, value: OutgoingHeaderValue): this {
    this.#headers.set(name, value);
    return this;
  }

  appendHeader(name: string, value: OutgoingHeaderValue): this {
    this.#headers.append(name, value);
    return this;
  }

  setHeaders(headers: Headers | Map<string, OutgoingHeaderValue>): this {
    this.#headers.setAll(headers);
    return this;
  }

  getHeader(name: string): OutgoingHeaderValue | undefined {
    return this.#headers.get(name);
  }

  getHeaders(): Record<string, OutgoingHeaderValue> {
    return this.#headers.toObject();
  }

  getHeaderNames(): string[] {
    return this.#headers.names();
  }

  getRawHeaderNames(): string[] {
    return this.#headers.rawNames();
  }

  hasHeader(name: string): boolean {
    return this.#headers.has(name);
  }

  removeHeader(name: string): void {
    this.#headers.remove(name);
    this.#removed.add(name.toLowerCase());
  }

  /** Sends the headers now; a body the method or the head tells of streams after them, as `write()` does. */
  flushHeaders(): void {
    if (this.#own) {
      this.#own.flushHeaders();
      return;
    }
    this.#calls?.push(['flushHeaders']);
    this.#sendHead();
  }

  #sendHead(): void {
    this.#renderHeaders();
    if (hasBody(this.#wire, this.method)) this.#body.open();
    this.#sent = true;
    this.#startDispatch();
  }

  write(chunk: Chunk, encodingOrCb?: string | null | WriteCallback, cb?: WriteCallback): boolean {
    if (this.#own) return this.#own.write(chunk, encodingOrCb, cb);
    const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
    const bytes = chunkBytes(chunk, typeof encodingOrCb === 'function' ? null : encodingOrCb);
    if (this.finished || this.destroyed) {
      this.#writeError(
        this.finished ? streamWriteAfterEndError() : streamDestroyedError('write'),
        done,
      );
      return false;
    }
    this.#calls?.push(['write', chunk, encodingOrCb, cb]);
    this.#renderHeaders();
    this.#wrote = true;
    // A destroy before the socket's write completion drops the callback; a close
    // before its connect fails it.
    const told = done
      ? (err?: Error) => {
          if (err) done(err);
          else if (!this.destroyed) done(null);
        }
      : undefined;
    return this.#held.hold(bytes, told, this.#sent) ?? this.#pass(bytes, told);
  }

  #pass = (bytes: Uint8Array, told: Told, full = false): boolean => {
    if (this.destroyed) return false;
    this.#held.release(this.#pass);
    this.#body.needDrain ||= full;
    const ok = this.#body.write(bytes);
    this.#send(told);
    this.#startDispatch();
    return ok;
  };

  /** What the members of `client-request-class.ts` stand on. */
  _output(): RequestOutput {
    const needDrain = this.#body.needDrain && !this.finished;
    const waits = this.#outputHeld || this.#writes.held > 0 || needDrain;
    return {
      own: this.#own,
      held: this.#held,
      queued: waits ? this.#body.queued : 0,
      needDrain,
      record: (method) => this.#calls?.push([method]),
      pass: this.#pass,
    };
  }

  /** `_http_outgoing.js:1034` */
  end(
    chunkOrCb?: Chunk | null | WriteCallback,
    encodingOrCb?: string | null | WriteCallback,
    endCb?: WriteCallback,
  ): this {
    if (this.#own) {
      // A head not rendered yet takes the length its message counts, not the cleared one's.
      if (this.#wire === null) this.#told = undefined;
      this.#own.end(chunkOrCb, encodingOrCb, endCb);
      return this;
    }
    const finishCb =
      typeof chunkOrCb === 'function'
        ? chunkOrCb
        : typeof encodingOrCb === 'function'
          ? encodingOrCb
          : endCb;
    // Node: a falsy chunk (`null`, `''`) writes nothing.
    const chunk = typeof chunkOrCb === 'function' || !chunkOrCb ? undefined : chunkOrCb;
    let bytes: Uint8Array | undefined;
    if (chunk !== undefined) {
      if (this.finished) {
        // `onError`: nothing once destroyed.
        if (!this.destroyed) this.#writeError(streamWriteAfterEndError(), finishCb);
        return this;
      }
      bytes = chunkBytes(chunk, typeof encodingOrCb === 'function' ? null : encodingOrCb);
    } else if (this.finished) {
      if (finishCb) {
        if (!this.writableFinished) this.on('finish', finishCb as () => void);
        else finishCb(streamAlreadyFinishedError('end'));
      }
      return this;
    }
    // Without the listener: it is on the request.
    this.#calls?.push(['end', chunk, typeof encodingOrCb === 'function' ? null : encodingOrCb]);
    const idle =
      this.socket?.destroyed && this.#sent && !this.#held.chunked && !bytes && !this.#held.length;
    if (this.#wire === null) this.#length = bytes?.byteLength ?? 0;
    this.#renderHeaders();
    const left = this.#held.end(this.#pass, bytes);
    if (!left && bytes !== undefined && !this.destroyed) this.#body.write(bytes);
    if (finishCb) this.once('finish', finishCb as () => void);
    this.#body.close();
    // `onFinish`: 'finish' with the socket's write completion, unless the socket errored.
    const finish = (): void => {
      if (!this.socket?._hadError) this.emit('finish');
    };
    // `_http_outgoing.js:1117`: nothing is left to write, so the socket's end does not matter.
    if (idle) deferTick(finish);
    else this.#send(finish);
    this.finished = true;
    this.#startDispatch();
    return this;
  }

  /** Node `write_`'s refusal: the callback, then `'error'` unless the request is destroyed. */
  #writeError(err: Error, done: WriteCallback | undefined): void {
    const destroyed = this.destroyed;
    deferTick(() => {
      done?.(err);
      if (!destroyed && !this.destroyed) this.emit('error', err);
    });
  }

  /** `_http_outgoing.js` `_writeRaw`: to the socket, or buffered until it is assigned. */
  #send(callback: Told): void {
    this.#sent = true;
    const socket = this.socket;
    // The socket was destroyed: the data goes nowhere.
    if (socket?.destroyed) return;
    if (socket && socket._httpMessage === this && socket.writable) {
      this.#flushOutput();
      if (callback) this.#writes.add(callback);
      return;
    }
    this.outputData.push({ callback });
    this.#outputHeld = true;
  }

  /** `_http_outgoing.js:1142`: the socket is assigned; what was buffered goes to it. */
  _flush(): void {
    this.#calls = null;
    if (this.#own) {
      this.#own.flushTo();
      return;
    }
    const socket = this.socket;
    if (!socket?.writable) return;
    this.#flushOutput();
    this.#writes.connect(socket);
    this.#startDispatch();
  }

  #flushOutput(): void {
    for (const { callback } of this.outputData) if (callback) this.#writes.add(callback);
    this.outputData = [];
    this.#outputHeld = false;
  }

  /** `_http_client.js:501` */
  abort(): void {
    if (this.aborted) return;
    this.aborted = true;
    // The queue of the socket's teardown.
    rootStreamTick(() => this.emit('abort'));
    this.destroy();
  }

  /** `_http_client.js:510` */
  destroy(err?: Error): this {
    if (this.destroyed) return this;
    this.destroyed = true;
    // Aborting: no more response data matters.
    this.res?._dump();
    this[kError] = err;
    this.socket?.destroy(err);
    return this;
  }

  /** `_http_client.js:1084` */
  clearTimeout(cb?: () => void): void {
    this.setTimeout(0, cb);
  }

  /** `_http_client.js:1049` */
  setTimeout(msecs: unknown, callback?: () => void): this {
    if (this._ended) return this;
    listenSocketTimeout(this);
    const ms = timerDuration(msecs, 'msecs');
    if (callback) this.once('timeout', callback);
    const arm = (socket: ClientSocket): void => {
      if (socket.connecting) socket.once('connect', () => socket.setTimeout(ms));
      else socket.setTimeout(ms);
    };
    if (this.socket) arm(this.socket);
    else this.once('socket', arm as () => void);
    return this;
  }

  setNoDelay(noDelay?: unknown): void {
    this.#tune('setNoDelay', [noDelay], () => assertNoDelay('setNoDelay', noDelay));
  }

  setSocketKeepAlive(enable?: unknown, initialDelay?: unknown): void {
    const check = () => assertKeepAlive('setSocketKeepAlive', enable);
    this.#tune('setKeepAlive', [enable, initialDelay], check);
  }

  #tune(method: string, args: unknown[], check: () => void): void {
    if (!this.#own || this.#outside) this.#asks(check);
    this.#own?.defer(method, args);
    this.#calls?.push(['defer', method, args]);
  }

  addTrailers(headers: Parameters<OutgoingMessage['addTrailers']>[0]): void {
    OutgoingMessage.prototype.addTrailers.call(this as never, headers);
    if (this.#own) return;
    this.#asks(() => {
      throw new NotImplementedError(
        'http.ClientRequest.addTrailers',
        'fetch sends no request trailers',
      );
    });
  }

  /** Throws for what the platform's exchange cannot do; as its error while the request has no socket yet. */
  #asks(check: () => void): void {
    try {
      check();
    } catch (error) {
      if (this.#minted || this.#own) throw error;
      this.#refusal ??= error as Error;
    }
  }

  /** Node's `if (!this._header)`: a head cleared after it went out refuses here, unless the request is over. */
  #renderHeaders(): void {
    if (this.#wire === null || !(this.#header || this.destroyed)) this._implicitHeader();
  }

  /** `_http_outgoing.js:484`: a request says whether its connection stays. */
  #withConnection(wire: [string, string][]): [string, string][] {
    if (
      !this.#removed.has('connection') &&
      !wire.some(([name]) => name.toLowerCase() === 'connection')
    )
      wire.push(['Connection', this.agent && this.shouldKeepAlive ? 'keep-alive' : 'close']);
    return wire;
  }

  #endBody(): void {
    this.#held.close(this.#pass);
    if (this.#body.whole) this.#body.close();
    else this.#body.fail();
  }

  /** The exchange starts once the socket is assigned and the program sends: a rendered head waits. */
  #startDispatch(): void {
    const socket = this.socket;
    if (this.#body.started || socket === null || !this.#sent) return;
    this.#body.started = true;
    // First: an answer must find the socket connected, also to a write of a `'socket'` listener.
    runInFrame(this.#frame, () => this.#writes.connect(socket), undefined, []);
    void this.#dispatch(socket);
  }

  async #dispatch(socket: ClientSocket): Promise<void> {
    // The exchange goes out once the socket has connected (`#connect`).
    if (socket.sought) await socket.sought;
    await new Promise<void>((go) => loopTask(go));
    if (socket.destroyed) return;
    const [method, target] = this.#line;
    let result: TransportResult;
    try {
      result = await this.#transport(this, {
        socket,
        url: connectionUrl(this.#url, this.#tls, target),
        method,
        target,
        headers: this.#wire ?? [],
        framing: this.#framing,
        body: this.#body.stream,
        signal: socket.signal,
        begun: () => this.#body.written > 0 || this.finished,
        interim: (head) =>
          runInFrame(this.#frame, deferTask, undefined, [
            () => onInformation(socket, head, this.#options.joinDuplicateHeaders as boolean),
          ]),
      });
    } catch (err) {
      // After the socket's destroy the abort is ours. The server's close is the
      // socket's `'end'` (its read, a tick); any other failure its error.
      if (socket.destroyed) return;
      const failed = closedByPeer(err)
        ? () => deferTick(() => socket.peerEnded())
        : () => socket.destroy(systemCause(err) ?? (err as Error));
      runInFrame(this.#frame, failed, undefined, []);
      return;
    }
    // Out of this promise's job: what a listener throws is uncaught, not a rejection.
    runInFrame(this.#frame, deferTask, undefined, [() => this.#receive(socket, result)]);
  }

  #receive(socket: ClientSocket, result: TransportResult): void {
    if (socket.destroyed) return;
    const res = new IncomingMessageFromFetch(result.response, {
      req: this,
      socket,
      headers: result.headers,
      joinDuplicateHeaders: this.#options.joinDuplicateHeaders as boolean,
      activity: () => socket.activity(),
      complete: () => responseComplete(socket, this.#body.cut),
      broken: () => deferTick(() => socket.peerEnded()),
    });
    socket.activity();
    parserOnIncomingClient(socket, res, keepsAlive(this.method, this.#wire ?? [], result.response));
  }
}
