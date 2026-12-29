/**
 * `internalBinding('http_parser')`: Node v24.16.0's src/node_http_parser.cc over its own llhttp.
 */
import type { HttpParserDeps } from './load.ts';

interface Wasm {
  readonly memory: WebAssembly.Memory;
  _initialize(): void;
  malloc(size: number): number;
  free(at: number): void;
  parser_new(): number;
  parser_init(parser: number, type: number, lenient: number): void;
  llhttp_execute(parser: number, at: number, length: number): number;
  llhttp_finish(parser: number): number;
  llhttp_pause(parser: number): void;
  llhttp_resume(parser: number): void;
  llhttp_resume_after_upgrade(parser: number): void;
  llhttp_should_keep_alive(parser: number): number;
  llhttp_get_error_pos(parser: number): number;
  llhttp_get_error_reason(parser: number): number;
  llhttp_get_http_major(parser: number): number;
  llhttp_get_http_minor(parser: number): number;
  llhttp_get_method(parser: number): number;
  llhttp_get_status_code(parser: number): number;
  llhttp_get_upgrade(parser: number): number;
  errno_name(error: number): number;
  method_name(method: number): number;
}

/** callbacks.c's numbers. */
const Event = {
  messageBegin: 0,
  url: 1,
  status: 2,
  headerField: 3,
  headerValue: 4,
  headersComplete: 5,
  body: 6,
  messageComplete: 7,
  chunkExtension: 8,
  chunkHeader: 9,
  chunkComplete: 10,
} as const;
type Event = (typeof Event)[keyof typeof Event];
/** llhttp.h `llhttp_errno`. */
const HPE_PAUSED = 21;
const HPE_PAUSED_UPGRADE = 22;
const HPE_USER = 24;

const REQUEST = 1;
const RESPONSE = 2;
const kOnMessageBegin = 0;
const kOnHeaders = 1;
const kOnHeadersComplete = 2;
const kOnBody = 3;
const kOnMessageComplete = 4;
const kOnExecute = 5;
const MAX_HEADER_PAIRS = 32;
const MAX_CHUNK_EXTENSIONS = 16384;

/** Goes on with a chunk that is read in part. */
export type Rest = () => Rest | undefined;

/** A `net.Socket`'s handle as the parser reads it (`serve.ts`). */
export interface ConsumedHandle {
  /** Unset: the socket's stream has the bytes. What it returns comes again, in the next turn. */
  deliver?: ((chunk: Uint8Array) => Rest | undefined) | undefined;
}
/** Called by llhttp; the program cannot name it. */
const deliver = Symbol('deliver');
const began = Symbol('began');
const headed = Symbol('headed');
type Callback = (...args: unknown[]) => unknown;

/** A callback's error; `later`: what is left of it once a later one returned, as V8 then drops it. */
interface Thrown {
  readonly error?: unknown;
  readonly later: Thrown | undefined;
}
const LOST: Thrown = {
  get later() {
    return LOST;
  },
};

/** `methods` and `allMethods` as llhttp numbers them; the first list leaves RTSP's own out. */
const LAST_HTTP_METHOD = 33;
const QUERY = 46;

export function createParserBinding(module: WebAssembly.Module, deps: HttpParserDeps) {
  const { Buffer, Instance, NotImplementedError, asyncContext, runInFrame, maxHeaderSize, now } =
    deps;
  const {
    ArrayBuffer,
    ArrayBufferPrototypeSlice,
    ArrayPrototypeSort,
    Error,
    FinalizationRegistry,
    SafeSet,
    StringPrototypeSlice,
    Uint8Array,
  } = deps.primordials as unknown as Pick<
    typeof globalThis,
    'ArrayBuffer' | 'Error' | 'FinalizationRegistry' | 'Uint8Array'
  > & {
    ArrayBufferPrototypeSlice(buffer: ArrayBuffer, start: number, end: number): ArrayBuffer;
    ArrayPrototypeSort<T>(list: T[], compare: (a: T, b: T) => number): T[];
    readonly SafeSet: typeof Set;
    StringPrototypeSlice(text: string, start: number, end: number): string;
  };
  /** Whose `execute` is the innermost running: llhttp calls back inside it only. */
  let running: HTTPParser | undefined;
  const wasm = new Instance(module, {
    host: {
      on: (_parser: number, event: Event, at: number, length: number) =>
        // `size_t`
        (running as HTTPParser)[deliver](event, at, length >>> 0),
    },
  }).exports as unknown as Wasm;
  wasm._initialize();
  const collected = new FinalizationRegistry<number>((parser) => wasm.free(parser));

  /** `OneByteString`. */
  const text = (at: number, length: number): string =>
    Buffer.from(wasm.memory.buffer, at, length).toString('latin1');
  /** `Buffer::Copy`. */
  const copy = (at: number, length: number) =>
    Buffer.from(ArrayBufferPrototypeSlice(wasm.memory.buffer, at, at + length));
  const cString = (at: number): string => {
    const bytes = new Uint8Array(wasm.memory.buffer);
    let end = at;
    while (bytes[end] !== 0) end++;
    return text(at, end - at);
  };
  const trimmed = (value: string): string => {
    let end = value.length;
    while (end > 0 && (value[end - 1] === ' ' || value[end - 1] === '\t')) end--;
    return StringPrototypeSlice(value, 0, end);
  };
  const absent = (member: string, hint: string): never => {
    throw new NotImplementedError(`_http_common.HTTPParser.${member}`, hint);
  };
  /** Node ends the process here (`CHECK`). */
  const check = (ok: boolean, member: string): void => {
    if (!ok) absent(member, 'arguments Node aborts the process on');
  };
  const NO_ASYNC_ID = 'rifty gives a parser no async id';

  /** Of one server: its connections, the idle ones first, then by when their message began. */
  class ConnectionsList {
    readonly #all = new SafeSet<HTTPParser>();
    readonly #active = new SafeSet<HTTPParser>();

    static track(list: ConnectionsList | undefined, parser: HTTPParser, active: boolean): void {
      if (!list) return;
      list.#all.add(parser);
      if (active) list.#active.add(parser);
      else list.#active.delete(parser);
    }

    static drop(list: ConnectionsList | undefined, parser: HTTPParser): void {
      if (!list) return;
      list.#all.delete(parser);
      list.#active.delete(parser);
    }

    static #sorted(set: Set<HTTPParser>): HTTPParser[] {
      return ArrayPrototypeSort([...set], (a, b) => a[began] - b[began]);
    }

    all(): HTTPParser[] {
      return ConnectionsList.#sorted(this.#all);
    }

    idle(): HTTPParser[] {
      return this.all().filter((parser) => parser[began] === 0);
    }

    active(): HTTPParser[] {
      return ConnectionsList.#sorted(this.#active);
    }

    /** Told once each. */
    expired(headersMs: number, requestMs: number): HTTPParser[] {
      const swap = requestMs > 0 && headersMs > requestMs;
      const [headers, request] = swap ? [requestMs, headersMs] : [headersMs, requestMs];
      const at = now();
      return this.active().filter((parser) => {
        const age = at - parser[began];
        const over =
          (headers > 0 && !parser[headed] && age > headers) || (request > 0 && age > request);
        if (over) this.#active.delete(parser);
        return over;
      });
    }
  }

  class HTTPParser {
    static REQUEST = REQUEST;
    static RESPONSE = RESPONSE;
    static kOnMessageBegin = kOnMessageBegin;
    static kOnHeaders = kOnHeaders;
    static kOnHeadersComplete = kOnHeadersComplete;
    static kOnBody = kOnBody;
    static kOnMessageComplete = kOnMessageComplete;
    static kOnExecute = kOnExecute;
    static kOnTimeout = 6;
    static kLenientNone = 0;
    static kLenientHeaders = 1 << 0;
    static kLenientChunkedLength = 1 << 1;
    static kLenientKeepAlive = 1 << 2;
    static kLenientTransferEncoding = 1 << 3;
    static kLenientVersion = 1 << 4;
    static kLenientDataAfterClose = 1 << 5;
    static kLenientOptionalLFAfterCR = 1 << 6;
    static kLenientOptionalCRLFAfterChunk = 1 << 7;
    static kLenientOptionalCRBeforeLF = 1 << 8;
    static kLenientSpacesAfterChunkSize = 1 << 9;
    static kLenientAll = (1 << 10) - 1;

    [callback: number]: unknown;
    /** When its message began; 0 between two. */
    [began] = 0;
    /** That message's headers are in. */
    [headed] = false;
    #list: ConnectionsList | undefined;
    #handle: ConsumedHandle | undefined;
    /** Ends an `execute` of its own reading where Node's program runs its ticks. */
    #steps = false;
    #stepped = false;
    /** What `kOnExecute` is told of. */
    #current: Uint8Array | undefined;
    /** `llhttp_t`; 0 once closed. */
    #parser = wasm.parser_new();
    #type = 0;
    #frame: object | null = null;
    #fields: string[] = [];
    #values: string[] = [];
    #url = '';
    #statusMessage = '';
    #flushed = false;
    /** Its message is whole, and nobody was told yet. */
    #completes = false;
    #freed = false;
    #headerBytes = 0;
    #extensionBytes = 0;
    #maxHeaderSize = maxHeaderSize;
    /** The code and the reason a callback ended the parse with. */
    #refused: readonly [string, string] | undefined;
    #thrown: Thrown | undefined;
    #data: readonly [at: number, length: number] = [0, 0];
    /** Its `execute`s that are running, one in a callback of another, and the bytes of the innermost. */
    #runs = 0;
    #chunk: readonly [from: number, to: number] = [0, 0];

    constructor() {
      collected.register(this, this.#parser, this);
    }

    initialize(
      type: number,
      resource: object,
      maxSize = 0,
      lenient = 0,
      connections?: ConnectionsList | null,
    ): void {
      if (!this.#parser) return;
      check(type === REQUEST || type === RESPONSE, 'initialize');
      check(resource !== null && typeof resource === 'object', 'initialize');
      check(typeof maxSize === 'number' && typeof lenient === 'number', 'initialize');
      check(connections == null || connections instanceof ConnectionsList, 'initialize');
      wasm.parser_init(this.#parser, type, lenient);
      this.#type = type;
      this.#frame = asyncContext.c;
      this.#maxHeaderSize = maxSize || maxHeaderSize;
      this.#fields = [];
      this.#values = [];
      this.#url = this.#statusMessage = '';
      this.#flushed = this.#freed = this.#completes = false;
      this.#headerBytes = 0;
      this[headed] = false;
      this.#list = connections ?? undefined;
      if (!connections) return;
      this[began] = now();
      ConnectionsList.track(connections, this, true);
    }

    execute(data: ArrayBufferView): number | Error | undefined {
      if (!this.#parser) return;
      check(ArrayBuffer.isView(data), 'execute');
      const length = data.byteLength;
      const at = wasm.malloc(length || 1);
      try {
        new Uint8Array(wasm.memory.buffer).set(
          new Uint8Array(data.buffer, data.byteOffset, length),
          at,
        );
        return this.#run(at, length, () => wasm.llhttp_execute(this.#parser, at, length));
      } finally {
        wasm.free(at);
      }
    }

    finish(): Error | undefined {
      if (!this.#parser) return;
      const end = this.#run(0, 0, () => wasm.llhttp_finish(this.#parser));
      return typeof end === 'number' ? undefined : end;
    }

    close(): void {
      if (!this.#parser) return;
      collected.unregister(this);
      // Inside its own `execute`, however deep, llhttp still reads it.
      if (this.#runs) collected.register(this, this.#parser);
      else wasm.free(this.#parser);
      this.#parser = 0;
    }

    /** It ends the async resource: the pool keeps no program's context. */
    free(): void {
      this.#frame = null;
    }

    remove(): void {
      this.#freed = true;
      ConnectionsList.drop(this.#list, this);
    }

    pause(): void {
      if (this.#parser) wasm.llhttp_pause(this.#parser);
    }

    resume(): void {
      if (this.#parser) wasm.llhttp_resume(this.#parser);
    }

    /** `Parser::Consume`: it reads the socket itself, past the stream's `'data'`. */
    consume(handle: ConsumedHandle): void {
      this.#handle = handle;
      handle.deliver = (chunk) => this.#read(chunk);
    }

    unconsume(): void {
      if (this.#handle) this.#handle.deliver = undefined;
      this.#handle = undefined;
    }

    /**
     * `Parser::OnStreamRead`. `on_body` is a `MakeCallback` there: the program's ticks and jobs run before
     * the parser goes on. Nothing runs jobs in the middle of a turn here, so the rest waits for the next.
     */
    #read(chunk: Uint8Array, from = 0): Rest | undefined {
      if (this.#completes) {
        this.#completes = false;
        const told = this[kOnMessageComplete] as Callback | null;
        if (told) runInFrame(this.#frame, told, this, []);
      }
      this.#steps = true;
      this.#stepped = false;
      let read: number | Error | undefined;
      try {
        read = this.execute(from ? chunk.subarray(from) : chunk);
      } finally {
        this.#steps = false;
      }
      if (this.#stepped) return () => this.#read(chunk, from + (read as number));
      // `undefined`: an exception, told already.
      if (read === undefined) return;
      // Of the whole chunk, as Node's, which stops nowhere in it.
      if (typeof read === 'number') read += from;
      else (read as Error & { bytesParsed: number }).bytesParsed += from;
      this.#current = chunk;
      try {
        const told = this[kOnExecute] as Callback | null;
        if (told) runInFrame(this.#frame, told, this, [read]);
      } finally {
        this.#current = undefined;
      }
    }

    getCurrentBuffer(): Uint8Array {
      if (this.#current) return this.#current;
      const [at, length] = this.#data;
      return copy(at, length);
    }

    getAsyncId(): never {
      return absent('getAsyncId', NO_ASYNC_ID);
    }

    asyncReset(): never {
      return absent('asyncReset', NO_ASYNC_ID);
    }

    getProviderType(): never {
      return absent('getProviderType', NO_ASYNC_ID);
    }

    /** `Parser::Execute`. */
    #run(at: number, length: number, step: () => number): number | Error | undefined {
      const outer = running;
      const chunk = this.#chunk;
      const parser = this.#parser;
      running = this;
      this.#runs++;
      this.#chunk = [at, at + length];
      this.#data = [at, length];
      this.#thrown = undefined;
      let error: number;
      try {
        error = step();
      } finally {
        running = outer;
        this.#runs--;
        this.#chunk = chunk;
        this.#data = [0, 0];
      }
      let read = length;
      if (error !== 0) {
        // `finish` reads nothing: a position is one an earlier stop left.
        read = at ? wasm.llhttp_get_error_pos(parser) - at : 0;
        // Not a real pause: a way to stop early.
        if (error === HPE_PAUSED_UPGRADE) {
          error = 0;
          wasm.llhttp_resume_after_upgrade(parser);
        } else if (error === HPE_PAUSED && this.#stepped) {
          error = 0;
          wasm.llhttp_resume(parser);
        }
      }
      const thrown = this.#thrown as Thrown | undefined;
      if (thrown === LOST) return;
      const stopped = error !== 0 && !wasm.llhttp_get_upgrade(parser);
      // The parse error takes the place of one thrown at the start.
      if (thrown && !(stopped && thrown.later !== LOST)) throw thrown.error;
      if (!stopped) return read;
      const refused = error === HPE_USER ? this.#refused : undefined;
      const [code, reason] = refused ?? [
        cString(wasm.errno_name(error)),
        cString(wasm.llhttp_get_error_reason(parser)),
      ];
      return Object.assign(new Error('Parse Error'), { bytesParsed: read, code, reason });
    }

    #step(): number {
      this.#stepped = this.#steps;
      return this.#steps ? HPE_PAUSED : 0;
    }

    #refuse(code: string, reason: string): number {
      this.#refused = [code, reason];
      return HPE_USER;
    }

    /** `InternalCallbackScope`: in the async context `initialize` ran in. `failed`: it threw. */
    #call(name: number, args: unknown[], failed: number): number {
      const callback = this[name];
      if (typeof callback !== 'function') return 0;
      try {
        const answer = runInFrame(this.#frame, callback as Callback, this, args);
        // `IntegerValue`, then an `int`.
        const value = name === kOnHeadersComplete ? Number(answer) | 0 : 0;
        this.#thrown = this.#thrown?.later;
        return value;
      } catch (error) {
        // `on_message_begin` keeps no note of it.
        this.#thrown = { error, later: name === kOnMessageBegin ? this.#thrown?.later : LOST };
        return failed;
      }
    }

    #headers(): string[] {
      const pairs: string[] = [];
      for (let i = 0; i < this.#values.length; i++) {
        pairs[2 * i] = this.#fields[i] as string;
        pairs[2 * i + 1] = trimmed(this.#values[i] as string);
      }
      return pairs;
    }

    #flush(): void {
      if (typeof this[kOnHeaders] !== 'function') return;
      this.#call(kOnHeaders, [this.#headers(), this.#url], 0);
      this.#url = '';
      this.#flushed = true;
    }

    #headersComplete(): number {
      this[headed] = true;
      this.#headerBytes = 0;
      if (typeof this[kOnHeadersComplete] !== 'function') return 0;
      const parser = this.#parser;
      const request = this.#type === REQUEST;
      let headers: string[] | undefined;
      let url: string | undefined;
      if (this.#flushed) this.#flush();
      else {
        headers = this.#headers();
        if (request) url = this.#url;
      }
      this.#fields = [];
      this.#values = [];
      return this.#call(
        kOnHeadersComplete,
        [
          wasm.llhttp_get_http_major(parser),
          wasm.llhttp_get_http_minor(parser),
          headers,
          request ? wasm.llhttp_get_method(parser) : undefined,
          url,
          request ? undefined : wasm.llhttp_get_status_code(parser),
          request ? undefined : this.#statusMessage,
          wasm.llhttp_get_upgrade(parser) !== 0,
          wasm.llhttp_should_keep_alive(parser) !== 0,
        ],
        -1,
      );
    }

    #header(event: Event, at: number, length: number): number {
      this.#headerBytes += length;
      if (this.#headerBytes >= this.#maxHeaderSize)
        return this.#refuse('HPE_HEADER_OVERFLOW', 'Header overflow');
      const part = text(at, length);
      const fields = this.#fields;
      const values = this.#values;
      // Once headers were spilled, `Flush` runs ticks ahead of each message's head, here as its method is read.
      let ticks = event === Event.url && this.#flushed && this.#url === '';
      if (event === Event.url) this.#url += part;
      else if (event === Event.status) this.#statusMessage += part;
      else if (event === Event.headerField) {
        if (fields.length === values.length) {
          fields.push('');
          if (fields.length === MAX_HEADER_PAIRS) {
            // Out of room there: spilled to the program.
            fields.pop();
            this.#flush();
            this.#fields = [''];
            this.#values = [];
            ticks = true;
          }
        }
        this.#fields[this.#fields.length - 1] += part;
      } else {
        if (values.length !== fields.length) values.push('');
        values[values.length - 1] += part;
      }
      return ticks ? this.#step() : 0;
    }

    /** The settings' callbacks. */
    [deliver](event: Event, at: number, given: number): number {
      if (this.#freed) return 0;
      // Left open by an `execute` inside a callback, in bytes that are gone: Node takes the distance for its length.
      const gone = given > 0 && (at < this.#chunk[0] || at + given > this.#chunk[1]);
      const length = gone ? Number.POSITIVE_INFINITY : given;
      switch (event) {
        case Event.messageBegin:
          this.#fields = [];
          this.#values = [];
          this.#url = this.#statusMessage = '';
          this.#extensionBytes = 0;
          this[headed] = false;
          this[began] = now();
          ConnectionsList.track(this.#list, this, true);
          this.#call(kOnMessageBegin, [], 0);
          return 0;
        case Event.headersComplete:
          return this.#headersComplete();
        case Event.body:
          if (length === 0) return 0;
          // Node aborts the process on the copy.
          if (gone) return this.#refuse('HPE_USER', 'execute() inside a callback left a body open');
          this.#refused = ['HPE_JS_EXCEPTION', 'JS Exception'];
          return this.#call(kOnBody, [copy(at, length)], HPE_USER) || this.#step();
        case Event.messageComplete:
          this[began] = 0;
          ConnectionsList.track(this.#list, this, false);
          // Trailers: `Flush` runs ticks and jobs, then the message is complete.
          if (this.#fields.length > 0) {
            this.#flush();
            this.#completes = this.#steps;
            if (this.#steps) return this.#step();
          }
          return this.#call(kOnMessageComplete, [], -1);
        case Event.chunkExtension:
          this.#extensionBytes += length;
          return this.#extensionBytes > MAX_CHUNK_EXTENSIONS
            ? this.#refuse('HPE_CHUNK_EXTENSIONS_OVERFLOW', 'Chunk extensions overflow')
            : 0;
        case Event.chunkHeader:
          this.#extensionBytes = 0;
          this.#headerBytes = 0;
          return 0;
        case Event.chunkComplete:
          this.#headerBytes = 0;
          return 0;
        default:
          return this.#header(event, at, length);
      }
    }
  }

  const allMethods = Array.from({ length: QUERY + 1 }, (_, method) =>
    cString(wasm.method_name(method)),
  );
  const methods = allMethods.filter((_, method) => method <= LAST_HTTP_METHOD || method === QUERY);
  return { HTTPParser, ConnectionsList, methods, allMethods };
}
