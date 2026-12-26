import {
  asyncContext,
  bufferOf,
  byteLengthOf,
  isUint32Array,
  runInFrame,
} from '@riftydev/io/internal';
import {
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
  u32,
  windowOf,
} from './checks';
import type { Allocation, ZlibContext } from './context';
/**
 * Port of Node.js v24.16.0 src/node_zlib.cc — Copyright Node.js contributors, MIT
 * (generated/LICENSE). ZlibContext + CompressionStream/ZlibStream as Node's `binding.Zlib` handle
 * (`init`/`write`/`writeSync`/`params`/`reset`/`close`, the `_writeState` array, `onerror`) and
 * `binding.crc32`, over zlib.wasm (ADR-0573). The handle owns its z_stream in wasm memory; a write
 * copies its input in and its output out (C points into the JS buffers instead). Node's `CHECK`s
 * and `UNREACHABLE`s abort the process; here they throw.
 */
import type { ZlibEngine } from './engine';

const { Error, Uint8Array, Uint32Array } = globalThis;
const encoder = new TextEncoder();
const encode = encoder.encode.bind(encoder);
const { isInteger } = Number;
const { isView } = ArrayBuffer;
const { apply, deleteProperty } = Reflect;
const { defineProperty } = Object;

const { FinalizationRegistry } = globalThis;
const { register, unregister } = FinalizationRegistry.prototype;
/** A closed handle's. */
const NO_OPTIONS: Parameters<ZlibContext['init']> = [0, 0, 0, 0, new Uint8Array(0)];
const release = (memory: Allocation) => memory.release();

/** Queues `run` in a later turn of the host's loop. */
export type ScheduleWork = (run: () => void) => void;

export interface ZlibBinding {
  Zlib: new (mode: number) => ZlibHandle;
  crc32(data: ArrayBufferView | string, value: number): number;
}

export interface ZlibHandle {
  onerror?: (message: string, errno: number, code: string) => void;
  init(
    windowBits: number,
    level: number,
    memLevel: number,
    strategy: number,
    writeResult: Uint32Array,
    writeCallback: () => void,
    dictionary: unknown,
  ): void;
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
  const dropped = new FinalizationRegistry(release);
  let engine: ZlibEngine | undefined;
  const { getEngine } = {
    getEngine() {
      engine ??= loadEngine();
      return engine;
    },
  };
  const Zlib = nativeHandle(
    class implements ZlibHandle {
      declare onerror?: (message: string, errno: number, code: string) => void;
      #mode: number;
      /** Node's `MakeCallback`: in the async context the handle was made in. */
      readonly #frame = asyncContext.c;
      /** `init`'s, and the context over them: like Node, Init touches no zlib, so the first write, params or reset makes it. */
      #options: Parameters<ZlibContext['init']> | null = null;
      #ctx: ZlibContext | null = null;
      #writeResult: Uint32Array | null = null;
      #writeCallback: (() => void) | null = null;
      #queued: ((params?: boolean) => void) | undefined;
      #pendingClose = false;
      #closed = false;

      constructor(...args: [number]) {
        const mode = args[0];
        check(isInteger(mode) && mode >= NONE && mode <= UNZIP, 'invalid mode');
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
        check(this.#options !== null, 'close before init');
        apply(unregister, dropped, [this]);
        this.#options = NO_OPTIONS;
        this.#mode = NONE;
        this.#ctx?.close();
      }

      init(...args: Parameters<ZlibHandle['init']>): void {
        const wb = u32(args[0]);
        const lv = i32(args[1]);
        const ml = u32(args[2]);
        const st = u32(args[3]);
        const { 4: writeResult, 5: writeCallback, 6: dictionary } = args;
        check(isUint32Array(writeResult), 'writeResult');
        const result = nodeBytes(writeResult).bytes;
        check(byteLengthOf(result) >= 8, 'writeResult'); // CHECK_GE(Length(), 2); detached: length 0
        check(typeof writeCallback === 'function', 'writeCallback');
        const dict = isView(dictionary)
          ? new Uint8Array(nodeBytes(dictionary).bytes)
          : new Uint8Array(0);
        // Node writes the result at the start of the array's ArrayBuffer (`ab->Data()`).
        this.#writeResult = new Uint32Array(bufferOf(result), 0, 2);
        this.#writeCallback = writeCallback;
        const mode = this.#mode;
        if (!(wb === 0 && (mode === INFLATE || mode === GUNZIP || mode === UNZIP)))
          check(wb >= 8 && wb <= 15, 'invalid windowBits');
        check(lv >= -1 && lv <= 9, 'invalid compression level');
        check(ml >= 1 && ml <= 9, 'invalid memlevel');
        check(st <= 4, 'invalid strategy');
        this.#options = [lv, wb, ml, st, dict];
        // A second init() re-reads the options into the same context: the zlib stream continues.
        this.#ctx?.init(lv, wb, ml, st, dict);
      }

      params(...args: [number, number]): void {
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

      #context(): ZlibContext {
        check(this.#options !== null, 'handle used before init');
        if (this.#ctx === null) {
          const ctx = getEngine().context(this.#mode);
          apply(ctx.init, ctx, this.#options);
          apply(register, dropped, [this, ctx.memory, this]);
          this.#ctx = ctx;
        }
        return this.#ctx;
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

        check(this.#options !== null, 'write before init');
        check(!this.#closed, 'already finalized');
        check(!this.#queued, 'write in progress');
        check(!this.#pendingClose, 'pending close');
        const ctx = this.#context(); // fails before a write is marked in progress
        // Taken now, for both forms (memory model, ZlibContext): the input and `out`'s geometry.
        const inPtr = detached ? DETACHED_ERROR : ctx.guarded(() => ctx.snapshot(inView));
        const inBytes = inView === null ? 0 : byteLengthOf(inView);
        const outAt = outputMemory(outWindow ?? new Uint8Array(0));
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
          if (async) complete(() => runInFrame(this.#frame, finish, undefined, []));
          else finish();
        };
        this.#queued = run;
        if (async) schedule(run);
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

function nativeHandle<T extends ZlibBinding['Zlib']>(Zlib: T): T {
  // Native methods are enumerable and precede constructor. lib/zlib adds jsref last.
  const proto = Zlib.prototype;
  deleteProperty(proto, 'constructor');
  const keys = ['write', 'writeSync', 'close', 'init', 'params', 'reset'];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    defineProperty(proto, key, { __proto__: null, enumerable: true } as PropertyDescriptor);
  }
  defineProperty(proto, 'constructor', {
    __proto__: null,
    value: Zlib,
    writable: true,
    configurable: true,
  } as PropertyDescriptor);
  defineProperty(Zlib, 'name', { __proto__: null, value: 'Zlib' } as PropertyDescriptor);

  return Zlib;
}
