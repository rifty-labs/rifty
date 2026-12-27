import {
  asyncContext,
  bufferOf,
  byteLengthOf,
  isUint32Array,
  runInFrame,
} from '@riftydev/io/internal';
import type { BrotliEngine } from './brotli';
import type { CompressionContext } from './caller-memory';
import {
  BROTLI_DECODE,
  BROTLI_ENCODE,
  type CompressionError,
  DETACHED_ERROR,
  GUNZIP,
  INFLATE,
  NONE,
  UNZIP,
  Z_BLOCK,
  Z_FINISH,
  check,
  i32,
  nodeBytes,
  outputMemory,
  refuseWindow,
  u32,
  windowOf,
} from './checks';
/**
 * Port of Node.js v24.16.0 src/node_zlib.cc — Copyright Node.js contributors, MIT
 * (generated/LICENSE). CompressionStream over a context: Node's `binding.Zlib`, `BrotliEncoder` and
 * `BrotliDecoder` handles (`init`/`write`/`writeSync`/`params`/`reset`/`close`, the `_writeState`
 * array, `onerror`) and `binding.crc32`, over zlib.wasm (ADR-0573) and brotli.wasm (ADR-0692). The
 * handle owns its codec state in wasm memory; a write copies its input in and its output out (C points
 * into the JS buffers instead). Node's `CHECK`s and `UNREACHABLE`s abort the process; here they throw.
 */
import type { ZlibEngine } from './zlib';

const { Error, Uint8Array, Uint32Array } = globalThis;
const encoder = new TextEncoder();
const encode = encoder.encode.bind(encoder);
const { isInteger } = Number;
const { isView } = ArrayBuffer;
const { apply, deleteProperty } = Reflect;
const { defineProperty } = Object;

const { FinalizationRegistry } = globalThis;
const { register, unregister } = FinalizationRegistry.prototype;
const nothing = () => null;
const release = (memory: CompressionContext['memory']) => memory.release();

/** Queues `run` in a later turn of the host's loop. */
export type ScheduleWork = (run: () => void) => void;

export interface ZlibBinding {
  Zlib: new (mode: number) => ZlibHandle;
  crc32(data: ArrayBufferView | string, value: number): number;
}

export interface BrotliBinding {
  BrotliEncoder: new (mode: number) => BrotliHandle;
  BrotliDecoder: new (mode: number) => BrotliHandle;
}

type ZlibInit = [
  windowBits: number,
  level: number,
  memLevel: number,
  strategy: number,
  writeResult: Uint32Array,
  writeCallback: () => void,
  dictionary: unknown,
];
type BrotliInit = [
  params: Uint32Array,
  writeResult: Uint32Array,
  writeCallback: () => void,
  dictionary?: unknown,
];
export type ZlibHandle = StreamHandle<ZlibInit>;
export type BrotliHandle = StreamHandle<BrotliInit>;

export interface StreamHandle<Init extends unknown[]> {
  onerror?: (message: string, errno: number, code: string) => void;
  init(...args: Init): void;
  write(...args: WriteArgs): void;
  writeSync(...args: WriteArgs): void;
  params(level: number, strategy: number): void;
  reset(): void;
  close(): void;
}

type WriteArgs = [
  flush: number,
  input: ArrayBufferView | null,
  inOff: number,
  inLen: number,
  out: ArrayBufferView,
  outOff: number,
  outLen: number,
];

/** One of Node's CompressionStream instantiations. */
interface Kind<Init extends unknown[], C extends CompressionContext> {
  readonly name: string;
  readonly firstMode: number;
  readonly lastMode: number;
  /** Where in `init`'s arguments the write result is; its callback and the dictionary follow. */
  readonly resultAt: number;
  /** Reads the engine's file. */
  context(mode: number): C;
  /** `init`'s own arguments, read; then checked, with the dictionary; then what it does to the context. */
  read(args: Init): (dictionary: unknown, mode: number) => (ctx: C) => CompressionError | null;
  /** Like Node, `init` of a deflate handle touches no zlib: the first write, `params` or `reset` makes the context. */
  readonly startsAtInit: boolean;
  /** Brotli's `params` does nothing in Node. */
  readonly takesParams: boolean;
  /** Of the async writes of the handles that take turns. */
  readonly line?: Line;
  takesTurns?(handle: object): boolean;
}

type Owned = Record<symbol, { readonly cb?: unknown } | undefined>;

interface Turns {
  readonly schedule: ScheduleWork;
  readonly complete: ScheduleWork;
  readonly enqueue: ScheduleWork;
}

interface Waiting {
  readonly run: () => void;
  next: Waiting | null;
}

/**
 * One-shot Brotli calls (`brotliCompress`, `brotliDecompress`) work one at a time, in their order: each
 * takes 33 MiB and more of one wasm memory that never shrinks, where Node's pool runs four (ADR-0692). The
 * line orders writes and is held between none: a call's next write goes first, and one that never comes
 * delays nobody. A stream does not enter it.
 */
class Line {
  #first: Waiting | null = null;
  #last: Waiting | null = null;
  #busy = false;
  readonly #schedule: ScheduleWork;

  constructor(schedule: ScheduleWork) {
    this.#schedule = schedule;
  }

  enter(run: () => void, continues: boolean): void {
    const waiting: Waiting = { run, next: null };
    if (this.#first === null) this.#first = this.#last = waiting;
    else if (continues) {
      waiting.next = this.#first;
      this.#first = waiting;
    } else {
      (this.#last as Waiting).next = waiting;
      this.#last = waiting;
    }
    if (this.#busy) return;
    this.#busy = true;
    this.#start();
  }

  /** The write that ran is over, its callback included: the next one starts in a later turn. */
  leave(): void {
    if (this.#first === null) this.#busy = false;
    else this.#start();
  }

  #start(): void {
    this.#schedule(() => {
      const waiting = this.#first as Waiting;
      this.#first = waiting.next;
      if (this.#first === null) this.#last = null; // it would keep the call after its end
      waiting.run();
    });
  }
}

/**
 * Node's zlib binding over the engine `loadEngine()` makes (`new ZlibEngine(zlibModule)`) on the
 * first operation that needs it (a write, `params`, `reset`, `crc32`) — a load failure throws
 * `ZlibEngineError` there, every time.
 */
export function createZlibBinding(
  loadEngine: () => ZlibEngine,
  schedule: ScheduleWork,
  complete: ScheduleWork,
  enqueue: ScheduleWork = queueMicrotask,
): ZlibBinding {
  let engine: ZlibEngine | undefined;
  const { getEngine } = {
    getEngine() {
      engine ??= loadEngine();
      return engine;
    },
  };
  const Zlib = streamHandle<ZlibInit, ReturnType<ZlibEngine['context']>>(
    {
      name: 'Zlib',
      firstMode: NONE,
      lastMode: UNZIP,
      resultAt: 4,
      takesParams: true,
      startsAtInit: false,
      context: (mode) => getEngine().context(mode),
      read(args) {
        const wb = u32(args[0]);
        const lv = i32(args[1]);
        const ml = u32(args[2]);
        const st = u32(args[3]);
        return (dictionary, mode) => {
          const dict = isView(dictionary)
            ? new Uint8Array(nodeBytes(dictionary).bytes)
            : new Uint8Array(0);
          if (!(wb === 0 && (mode === INFLATE || mode === GUNZIP || mode === UNZIP)))
            check(wb >= 8 && wb <= 15, 'invalid windowBits');
          check(lv >= -1 && lv <= 9, 'invalid compression level');
          check(ml >= 1 && ml <= 9, 'invalid memlevel');
          check(st <= 4, 'invalid strategy');
          return (ctx) => {
            ctx.init(lv, wb, ml, st, dict);
            return null;
          };
        };
      },
    },
    { schedule, complete, enqueue },
  );

  return {
    Zlib,
    crc32(data, value) {
      check(isView(data) || typeof data === 'string', 'crc32 data');
      check(isInteger(value) && value >= 0 && value <= 0xffffffff, 'crc32 value');
      // Utf8Value: lone surrogates → U+FFFD, as TextEncoder.
      const bytes = typeof data === 'string' ? encode(data) : nodeBytes(data).bytes;
      return getEngine().crc32(bytes, value);
    },
  };
}

/**
 * Node's Brotli handles. `init` makes the codec state, so the engine loads there. `ownerSymbol`: the key
 * `lib/zlib.js` names a handle's stream by; a one-shot call's stream has its callback as `cb`.
 */
export function createBrotliBinding(
  loadEngine: () => BrotliEngine,
  schedule: ScheduleWork,
  complete: ScheduleWork,
  ownerSymbol?: symbol,
  enqueue: ScheduleWork = queueMicrotask,
): BrotliBinding {
  let engine: BrotliEngine | undefined;
  const { getEngine } = {
    getEngine() {
      engine ??= loadEngine();
      return engine;
    },
  };
  const line = new Line(schedule);
  const handle = (name: string, mode: number) =>
    streamHandle<BrotliInit, ReturnType<BrotliEngine['context']>>(
      {
        name,
        firstMode: mode,
        lastMode: mode,
        resultAt: 1,
        takesParams: false,
        startsAtInit: true,
        context: (mode) => getEngine().context(mode),
        read(args) {
          const params = args[0];
          check(isUint32Array(params), 'params');
          return (dictionary) => {
            check(dictionary === undefined || isView(dictionary), 'dictionary');
            if (mode === BROTLI_ENCODE) refuseWindow(params);
            return (ctx) => ctx.init(dictionary && nodeBytes(dictionary).bytes, params);
          };
        },
        line,
        takesTurns: (handle) =>
          ownerSymbol !== undefined && typeof (handle as Owned)[ownerSymbol]?.cb === 'function',
      },
      { schedule, complete, enqueue },
    );
  return {
    BrotliEncoder: handle('BrotliEncoder', BROTLI_ENCODE),
    BrotliDecoder: handle('BrotliDecoder', BROTLI_DECODE),
  };
}

function streamHandle<Init extends unknown[], C extends CompressionContext>(
  kind: Kind<Init, C>,
  { schedule, complete, enqueue }: Turns,
): new (
  mode: number,
) => StreamHandle<Init> {
  const { line } = kind;
  const dropped = new FinalizationRegistry(release);
  return nativeHandle(
    kind.name,
    class implements StreamHandle<Init> {
      declare onerror?: (message: string, errno: number, code: string) => void;
      #mode: number;
      /** Node's `MakeCallback`: in the async context the handle was made in. */
      readonly #frame = asyncContext.c;
      /** `init`'s part in the context. */
      #start: ((ctx: C) => CompressionError | null) | null = null;
      #ctx: C | null = null;
      #writeResult: Uint32Array | null = null;
      #writeCallback: (() => void) | null = null;
      #queued: ((params?: boolean) => void) | undefined;
      #pendingClose = false;
      #closed = false;
      /** Set by the first async write. */
      #takesTurns: boolean | undefined;

      constructor(...args: [number]) {
        const mode = args[0];
        check(isInteger(mode) && mode >= kind.firstMode && mode <= kind.lastMode, 'invalid mode');
        this.#mode = mode;
      }

      write(...args: WriteArgs): void {
        this.#startWrite(true, args);
      }

      writeSync(...args: WriteArgs): void {
        this.#startWrite(false, args);
      }

      close(): void {
        if (this.#queued) {
          this.#pendingClose = true;
          return;
        }
        this.#pendingClose = false;
        this.#closed = true;
        check(this.#start !== null, 'close before init');
        apply(unregister, dropped, [this]);
        this.#start = nothing; // of a closed handle, as its mode
        this.#mode = kind.firstMode;
        this.#ctx?.close();
      }

      init(...args: Init): void {
        const checked = kind.read(args);
        const writeResult = args[kind.resultAt];
        const writeCallback = args[kind.resultAt + 1];
        check(isUint32Array(writeResult), 'writeResult');
        const result = nodeBytes(writeResult).bytes;
        check(byteLengthOf(result) >= 8, 'writeResult'); // CHECK_GE(Length(), 2); detached: length 0
        check(typeof writeCallback === 'function', 'writeCallback');
        this.#start = checked(args[kind.resultAt + 2], this.#mode);
        // Node writes the result at the start of the array's ArrayBuffer (`ab->Data()`).
        this.#writeResult = new Uint32Array(bufferOf(result), 0, 2);
        this.#writeCallback = writeCallback as () => void;
        // A second init() re-reads the options into the same context: the zlib stream continues.
        if (this.#ctx === null && !kind.startsAtInit) return;
        const err = this.#ctx === null ? this.#make() : this.#begin(this.#ctx);
        if (!err) return;
        this.#emitError(err);
        this.close(); // no stream comes of it
        const failure: Error & { code?: string } = new Error('Initialization failed');
        failure.code = 'ERR_ZLIB_INITIALIZATION_FAILED';
        throw failure;
      }

      params(...args: [number, number]): void {
        if (!kind.takesParams) return;
        const lv = i32(args[0]);
        const st = i32(args[1]);
        // A finish listener can change params after Z_FINISH was submitted. Take
        // Node's completed-work order so deflateParams cannot overwrite its output.
        this.#queued?.(true);
        const ctx = this.#context();
        const err = ctx.guarded(() => ctx.setParams(lv, st));
        if (err) this.#emitError(err);
      }

      reset(): void {
        if (this.#queued) throw new Error('Cannot reset zlib stream while a write is in progress');
        const ctx = this.#context();
        const err = ctx.guarded(() => ctx.resetStream());
        if (err) this.#emitError(err);
      }

      #context(): C {
        if (this.#ctx === null) this.#make();
        return this.#ctx as C | null as C;
      }

      #make(): CompressionError | null {
        check(this.#start !== null, 'handle used before init');
        const ctx = kind.context(this.#mode);
        this.#ctx = ctx;
        apply(register, dropped, [this, ctx.memory, this]);
        return this.#begin(ctx);
      }

      /** Once: `#start` holds the program's dictionary. */
      #begin(ctx: C): CompressionError | null {
        const start = this.#start as (ctx: C) => CompressionError | null;
        this.#start = nothing;
        return start(ctx);
      }

      #startWrite(async: boolean, args: WriteArgs): void {
        check(args.length === 7, 'write(flush, in, in_off, in_len, out, out_off, out_len)');
        const { 0: flushArg, 1: input, 2: inOff, 3: inLen, 4: out, 5: outOff, 6: outLen } = args;
        check(flushArg !== undefined, 'must provide flush value');
        const flush = u32(flushArg);
        check(flush <= Z_BLOCK, 'Invalid flush value');
        let inView: Uint8Array | null = null;
        let detached = false;
        if (input !== null) {
          check(isView(input), 'input is not a buffer');
          inView = windowOf(input, u32(inOff), u32(inLen), 'input');
          detached = inView === null;
        }
        check(isView(out), 'output is not a buffer');
        const outWindow = windowOf(out, u32(outOff), u32(outLen), 'output');
        detached ||= outWindow === null;

        check(this.#start !== null, 'write before init');
        check(!this.#closed, 'already finalized');
        check(!this.#queued, 'write in progress');
        check(!this.#pendingClose, 'pending close');
        const ctx = this.#context(); // fails before a write is marked in progress
        // Taken now, for both forms (memory model, ZlibContext): the input and `out`'s geometry.
        const inPtr = detached ? DETACHED_ERROR : ctx.guarded(() => ctx.snapshot(inView));
        const inBytes = inView === null ? 0 : byteLengthOf(inView);
        const outAt = outputMemory(outWindow ?? new Uint8Array(0));
        const continues = this.#takesTurns !== undefined;
        if (async) this.#takesTurns ??= kind.takesTurns?.(this) === true;
        const inLine = async && this.#takesTurns === true;
        let worked = false;
        // The binding reads offsets at completion. A concurrent params() can
        // have flushed another block into this write's output in the meantime.
        const run = (params = false) => {
          // A buffered end(data) follows the params flush. Apply the change
          // before that write would put the compressor into FINISH_STATE.
          if (params && flush === Z_FINISH && inBytes) return;
          if (worked || this.#queued !== run) return;
          worked = true;
          let error: CompressionError | null;
          try {
            error =
              typeof inPtr === 'object'
                ? inPtr
                : ctx.guarded(() => ctx.work(flush, inPtr, inBytes, outAt));
          } catch (e) {
            this.#queued = undefined;
            if (inLine) line?.leave();
            if (this.#pendingClose) this.#closeAfterFailure();
            throw e;
          }
          const finish = () => {
            if (this.#queued !== run) return;
            if (error) return this.#emitError(error);
            this.#queued = undefined;
            ctx.writeResult(this.#writeResult as Uint32Array);
            if (!async) return;
            try {
              apply(this.#writeCallback as () => void, this, []);
            } finally {
              if (this.#pendingClose) this.close();
            }
          };
          if (!async) return finish();
          complete(() => {
            try {
              runInFrame(this.#frame, finish, undefined, []);
            } finally {
              if (inLine) line?.leave();
            }
          });
        };
        this.#queued = run;
        if (inLine) line?.enter(run, continues);
        else if (async) schedule(run);
        else run();
      }

      /** Runs inside a `finally` that rethrows the write's exception: a close failure is not dropped. */
      #closeAfterFailure(): void {
        try {
          this.close();
        } catch (e) {
          enqueue(() => {
            throw e;
          });
        }
      }

      /** MakeCallback(onerror): Node runs the rest even when onerror throws. */
      #emitError(err: CompressionError): void {
        try {
          const onerror = this.onerror;
          if (onerror) apply(onerror, this, [err.message, err.err, err.code]);
        } finally {
          this.#queued = undefined; // no hope of rescue
          if (this.#pendingClose) this.close();
        }
      }
    },
  );
}

function nativeHandle<T extends abstract new (...args: never[]) => object>(
  name: string,
  Handle: T,
): T {
  // Native methods are enumerable and precede constructor. lib/zlib adds jsref last.
  const proto = Handle.prototype;
  deleteProperty(proto, 'constructor');
  const keys = ['write', 'writeSync', 'close', 'init', 'params', 'reset'];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    defineProperty(proto, key, { __proto__: null, enumerable: true } as PropertyDescriptor);
  }
  defineProperty(proto, 'constructor', {
    __proto__: null,
    value: Handle,
    writable: true,
    configurable: true,
  } as PropertyDescriptor);
  defineProperty(Handle, 'name', { __proto__: null, value: name } as PropertyDescriptor);

  return Handle;
}
