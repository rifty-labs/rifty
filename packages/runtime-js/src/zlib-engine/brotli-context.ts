/**
 * Port of Node.js v24.16.0 src/node_zlib.cc — Copyright Node.js contributors, MIT
 * (generated/LICENSE): BrotliEncoderContext and BrotliDecoderContext over brotli.wasm (ADR-0692).
 */
import { byteLengthOf } from '@riftydev/io/internal';
import type { BrotliEngine } from './brotli';
import { CallerMemory, type CompressionContext } from './caller-memory';
import { BROTLI_ENCODE, type CompressionError, type OutputMemory, UNSET } from './checks';
import { realm } from './realm';
import { WasmMemoryError } from './wasm-engine';

const { max } = realm;

const BROTLI_OPERATION_FINISH = 2;
const MAX_QUALITY = 11;
const RESULT_ERROR = 0;
const RESULT_NEEDS_MORE_INPUT = 2;
const ERROR_ALLOC_RING_BUFFER_1 = -26;
const Z_BUF_ERROR = -5;
/** A call's `size_t` and pointers, one word each. */
const AVAIL_IN = 0;
const NEXT_IN = 4;
const AVAIL_OUT = 8;
const NEXT_OUT = 12;
const ARGS_SIZE = 16;

const failed = (message: string, code: string, err = -1): CompressionError => ({
  message,
  code,
  err,
});

const COMPRESSION_FAILED = failed('Compression failed', 'ERR_BROTLI_COMPRESSION_FAILED');
const NO_INSTANCE = failed(
  'Could not initialize Brotli instance',
  'ERR_ZLIB_INITIALIZATION_FAILED',
);

class Allocation {
  state = 0;
  prepared = 0;
  dict = 0;
  args = 0;
  input = 0;
  constructor(
    private readonly engine: BrotliEngine,
    private readonly encodes: boolean,
  ) {}

  release(): void {
    const e = this.engine;
    if (this.state)
      if (this.encodes) e.x.BrotliEncoderDestroyInstance(this.state);
      else e.x.BrotliDecoderDestroyInstance(this.state);
    if (this.prepared) e.x.BrotliEncoderDestroyPreparedDictionary(this.prepared);
    if (this.dict) e.free(this.dict);
    if (this.args) e.free(this.args);
    if (this.input) e.free(this.input);
    this.state = this.prepared = this.dict = this.args = this.input = 0;
  }
}

export class BrotliContext extends CallerMemory implements CompressionContext {
  readonly memory: Allocation;
  private flush = 0;
  private lastResult: number;
  private error = 0;

  constructor(
    readonly engine: BrotliEngine,
    private readonly mode: number,
  ) {
    super();
    this.memory = new Allocation(engine, mode === BROTLI_ENCODE);
    this.lastResult = mode === BROTLI_ENCODE ? 0 : 1;
  }

  private get encodes(): boolean {
    return this.mode === BROTLI_ENCODE;
  }

  /** Init, then SetParams of every parameter given (`params[key]`, UNSET where not). */
  init(dictionary: Uint8Array | undefined, params?: Uint32Array): CompressionError | null {
    const x = this.engine.x;
    this.memory.release();
    this.forgetInput();
    try {
      this.memory.args = this.engine.malloc(ARGS_SIZE);
      this.memory.state = this.encodes
        ? x.BrotliEncoderCreateInstance(0, 0, 0)
        : x.BrotliDecoderCreateInstance(0, 0, 0);
      if (!this.memory.state) return NO_INSTANCE;
      const error = dictionary && byteLengthOf(dictionary) > 0 && this.attach(dictionary);
      if (error) return error;
    } catch (e) {
      if (!(e instanceof WasmMemoryError)) throw e;
      return NO_INSTANCE;
    }
    for (let key = 0; params && key < params.length; key++) {
      const value = params[key] as number;
      if (value === UNSET) continue;
      const set = this.encodes
        ? x.BrotliEncoderSetParameter(this.memory.state, key, value)
        : x.BrotliDecoderSetParameter(this.memory.state, key, value);
      if (!set) return failed('Setting parameter failed', 'ERR_BROTLI_PARAM_SET_FAILED');
    }
    return null;
  }

  /** The dictionary's copy lives as long as the state (Node keeps its own too). */
  private attach(dictionary: Uint8Array): CompressionError | null {
    const { x } = this.engine;
    const size = byteLengthOf(dictionary);
    this.memory.dict = this.engine.copyIn(dictionary);
    if (this.encodes) {
      this.memory.prepared = x.BrotliEncoderPrepareDictionary(
        0,
        size,
        this.memory.dict,
        MAX_QUALITY,
        0,
        0,
        0,
      );
      if (!this.memory.prepared)
        return failed('Failed to prepare brotli dictionary', 'ERR_ZLIB_DICTIONARY_LOAD_FAILED');
    }
    const attached = this.encodes
      ? x.BrotliEncoderAttachPreparedDictionary(this.memory.state, this.memory.prepared)
      : x.BrotliDecoderAttachDictionary(this.memory.state, 0, size, this.memory.dict);
    if (!attached)
      return failed('Failed to attach brotli dictionary', 'ERR_ZLIB_DICTIONARY_LOAD_FAILED');
    return null;
  }

  /** As Node: a new state without the parameters and the dictionary the stream was made with. */
  resetStream(): CompressionError | null {
    return this.init(undefined);
  }

  close(): void {
    this.memory.release();
    this.forgetInput();
  }

  /**
   * What the codec says when an allocation of its own fails. The encoder's is its `false`: Node's
   * build of it ends the process there instead (`exit(1)`; declared, compat).
   */
  protected memoryError(): CompressionError {
    return this.encodes ? COMPRESSION_FAILED : this.decoderError(ERROR_ALLOC_RING_BUFFER_1);
  }

  /** Not reached from `lib/zlib.js`; Node's is empty too. */
  setParams(): null {
    return null;
  }

  work(flush: number, inPtr: number, inLen: number, out: OutputMemory): CompressionError | null {
    const e = this.engine;
    const { args, state } = this.memory;
    const outPtr = out.isNull ? 0 : e.malloc(max(out.length, 1));
    try {
      this.cursor = out.offset;
      this.flush = flush;
      e.setU32(args + AVAIL_IN, inLen);
      e.setU32(args + NEXT_IN, inPtr);
      e.setU32(args + AVAIL_OUT, out.length);
      e.setU32(args + NEXT_OUT, outPtr);
      const a = args + AVAIL_IN;
      const b = args + NEXT_IN;
      const c = args + AVAIL_OUT;
      const d = args + NEXT_OUT;
      this.lastResult = this.encodes
        ? e.x.BrotliEncoderCompressStream(state, flush, a, b, c, d, 0)
        : e.x.BrotliDecoderDecompressStream(state, a, b, c, d, 0);
      if (!this.encodes) {
        if (this.lastResult === RESULT_ERROR) this.error = e.x.BrotliDecoderGetErrorCode(state);
      } else if (e.x.rifty_encoder_out_of_memory(state)) this.lastResult = 0; // the codec may say 1
      this.copyOut(outPtr, e.u32(args + NEXT_OUT), out.buffer);
    } finally {
      if (outPtr !== 0) e.free(outPtr);
    }
    this.keepRest(inPtr + inLen, e.u32(args + AVAIL_IN));
    return this.getErrorInfo();
  }

  writeResult(result: Uint32Array): void {
    result[1] = this.engine.u32(this.memory.args + AVAIL_IN);
    result[0] = this.engine.u32(this.memory.args + AVAIL_OUT);
  }

  private decoderError(error: number): CompressionError {
    const text = this.engine.cstring(this.engine.x.BrotliDecoderErrorString(error));
    return failed('Decompression failed', `ERR_${text}`, error);
  }

  private getErrorInfo(): CompressionError | null {
    if (this.encodes) return this.lastResult ? null : COMPRESSION_FAILED;
    if (this.error !== 0) return this.decoderError(this.error);
    if (this.flush === BROTLI_OPERATION_FINISH && this.lastResult === RESULT_NEEDS_MORE_INPUT)
      return failed('unexpected end of file', 'Z_BUF_ERROR', Z_BUF_ERROR);
    return null;
  }
}
