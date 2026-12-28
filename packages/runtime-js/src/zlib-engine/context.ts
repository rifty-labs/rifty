/**
 * Port of Node.js v24.16.0 src/node_zlib.cc — Copyright Node.js contributors, MIT
 * (generated/LICENSE): ZlibContext, one z_stream in wasm memory, over zlib.wasm (ADR-0573). Node's
 * `CHECK`s and `UNREACHABLE`s abort the process; here they throw.
 */
import { byteLengthOf } from '@riftydev/io/internal';
import { CallerMemory, type CompressionContext } from './caller-memory';
import {
  type CompressionError,
  DEFLATE,
  DEFLATERAW,
  GUNZIP,
  GZIP,
  INFLATE,
  INFLATERAW,
  NONE,
  type OutputMemory,
  UNZIP,
  Z_FINISH,
  check,
} from './checks';
import { realm } from './realm';
import type { ZlibEngine } from './zlib';

const { Uint8Array, WeakRef, apply, deref, fill, max } = realm;

/** wasm32 z_stream: 14 × 4 bytes. */
const Z_STREAM_SIZE = 56;
/** z_stream field offsets (zlib.h order). */
const ZS = {
  nextIn: 0,
  availIn: 4,
  nextOut: 12,
  availOut: 16,
  msg: 24,
} as const;
const Z_NO_FLUSH = 0;
const Z_OK = 0;
const Z_STREAM_END = 1;
const Z_NEED_DICT = 2;
const Z_DATA_ERROR = -3;
const Z_BUF_ERROR = -5;
const Z_DEFLATED = 8;
const GZIP_HEADER_ID1 = 0x1f;
const GZIP_HEADER_ID2 = 0x8b;
const ZLIB_ERROR_CODES: Record<number, string> = {
  0: 'Z_OK',
  1: 'Z_STREAM_END',
  2: 'Z_NEED_DICT',
  [-1]: 'Z_ERRNO',
  [-2]: 'Z_STREAM_ERROR',
  [-3]: 'Z_DATA_ERROR',
  [-4]: 'Z_MEM_ERROR',
  [-5]: 'Z_BUF_ERROR',
  [-6]: 'Z_VERSION_ERROR',
};

/** A port allocation that failed reaches the caller as zlib's own: Node's `Z_MEM_ERROR` path. */
const MEMORY_ERROR: CompressionError = {
  message: 'insufficient memory',
  code: 'Z_MEM_ERROR',
  err: -4,
};

// A finalizer holds only wasm state. No process closure or caller-owned buffer.
class Allocation {
  strm = 0;
  input = 0;
  dict = 0;
  mode = NONE;
  constructor(private readonly engine: ZlibEngine) {}

  release(): void {
    const e = this.engine;
    if (this.mode !== NONE) {
      const deflate = this.mode === DEFLATE || this.mode === GZIP || this.mode === DEFLATERAW;
      const status = deflate ? e.x.deflateEnd(this.strm) : e.x.inflateEnd(this.strm);
      check(status === Z_OK || status === Z_DATA_ERROR, 'deflateEnd/inflateEnd');
    }
    if (this.strm) e.free(this.strm);
    if (this.input) e.free(this.input);
    if (this.dict) e.free(this.dict);
    this.mode = NONE;
    this.strm = 0;
    this.input = 0;
    this.dict = 0;
  }
}

export class ZlibContext extends CallerMemory implements CompressionContext {
  readonly memory: Allocation;
  private err = 0;
  private flush = 0;
  private level = 0;
  private memLevel = 0;
  private strategy = 0;
  private windowBits = 0;
  private gzipIdBytesRead = 0;
  private dictionary: Uint8Array = new Uint8Array(0);
  /** The caller's `out` of the last write. */
  private out?: WeakRef<ArrayBufferLike>;
  constructor(
    readonly engine: ZlibEngine,
    private mode: number,
  ) {
    super();
    this.memory = new Allocation(engine);
  }

  protected memoryError(): CompressionError {
    return MEMORY_ERROR;
  }

  protected override inputFreed(): void {
    if (this.memory.strm === 0) return;
    // zlib must never see a pointer into a freed snapshot (params' deflate(Z_BLOCK) reads it).
    this.engine.setU32(this.memory.strm + ZS.nextIn, 0);
    this.engine.setU32(this.memory.strm + ZS.availIn, 0);
  }

  init(
    level: number,
    windowBits: number,
    memLevel: number,
    strategy: number,
    dictionary: Uint8Array,
  ): void {
    this.level = level;
    this.windowBits = windowBits;
    this.memLevel = memLevel;
    this.strategy = strategy;
    this.flush = Z_NO_FLUSH;
    this.err = Z_OK;
    if (this.mode === GZIP || this.mode === GUNZIP) this.windowBits += 16;
    if (this.mode === UNZIP) this.windowBits += 32;
    if (this.mode === DEFLATERAW || this.mode === INFLATERAW) this.windowBits *= -1;
    this.dictionary = dictionary;

    if (this.memory.dict !== 0) this.engine.free(this.memory.dict);
    this.memory.dict = 0;
  }

  private dictionaryAddress(): number {
    if (this.memory.dict === 0) this.memory.dict = this.engine.copyIn(this.dictionary);
    return this.memory.dict;
  }

  close(): void {
    this.memory.release();
    this.mode = NONE;
    this.dictionary = new Uint8Array(0);
    this.forgetInput();
    this.out = undefined;
  }

  /** Port-only: the z_stream's own 56 bytes in wasm memory (C keeps it inside the object). */
  private stream(): number {
    if (this.memory.strm === 0) {
      this.memory.strm = this.engine.malloc(Z_STREAM_SIZE);
      apply(fill, this.engine.heap(), [0, this.memory.strm, this.memory.strm + Z_STREAM_SIZE]);
    }
    return this.memory.strm;
  }

  /** SetBuffers + SetFlush + DoThreadPoolWork. Free the temporary output before returning. */
  work(flush: number, inPtr: number, inLen: number, out: OutputMemory): CompressionError | null {
    this.stream();
    const e = this.engine;
    // A buffer transferred away since the call gets no bytes (declared).
    const outPtr = out.isNull ? 0 : e.malloc(max(out.length, 1));
    try {
      this.cursor = out.offset;
      e.setU32(this.memory.strm + ZS.nextIn, inPtr);
      e.setU32(this.memory.strm + ZS.availIn, inLen);
      e.setU32(this.memory.strm + ZS.nextOut, outPtr);
      e.setU32(this.memory.strm + ZS.availOut, out.length);
      this.flush = flush;
      this.doThreadPoolWork();
      this.copyOut(outPtr, e.u32(this.memory.strm + ZS.nextOut), out.buffer);
      // Only a future deflateParams can write here. WeakRef pins its target
      // through the turn, so never create one for a finished stream.
      this.out =
        !out.isNull &&
        this.err !== Z_STREAM_END &&
        (this.mode === DEFLATE || this.mode === DEFLATERAW)
          ? new WeakRef(out.buffer)
          : undefined;
    } finally {
      if (outPtr !== 0) e.free(outPtr);
      e.setU32(this.memory.strm + ZS.nextOut, 0); // the next zlib call that writes gets its own buffer
    }
    this.keepRest(inPtr + inLen, e.u32(this.memory.strm + ZS.availIn));
    return this.getErrorInfo();
  }

  writeResult(result: Uint32Array): void {
    result[1] = this.engine.u32(this.memory.strm + ZS.availIn);
    result[0] = this.engine.u32(this.memory.strm + ZS.availOut);
  }

  private doThreadPoolWork(): void {
    const firstInitCall = this.initZlib();
    if (firstInitCall && this.err !== Z_OK) return;
    const e = this.engine;
    const x = e.x;
    const s = this.memory.strm;
    switch (this.mode) {
      case DEFLATE:
      case GZIP:
      case DEFLATERAW:
        this.err = x.deflate(s, this.flush);
        return;
      case UNZIP:
        this.sniffGzipHeader();
        break;
      case INFLATE:
      case GUNZIP:
      case INFLATERAW:
        break;
      default:
        check(false, 'unreachable mode in write');
    }
    this.err = x.inflate(s, this.flush);
    if (this.mode !== INFLATERAW && this.err === Z_NEED_DICT && byteLengthOf(this.dictionary) > 0) {
      this.err = this.setEngineDictionary('inflate');
      if (this.err === Z_OK) this.err = x.inflate(s, this.flush);
      else if (this.err === Z_DATA_ERROR) this.err = Z_NEED_DICT;
    }
    // Bytes left after a member: another member, or trailing garbage; zero padding is fine.
    while (
      e.u32(s + ZS.availIn) > 0 &&
      this.mode === GUNZIP &&
      this.err === Z_STREAM_END &&
      e.heap()[e.u32(s + ZS.nextIn)] !== 0x00
    ) {
      this.resetStream();
      this.err = x.inflate(s, this.flush);
    }
  }

  /** UNZIP: `1f 8b` → GUNZIP, anything else → INFLATE; the two bytes may span writes. */
  private sniffGzipHeader(): void {
    const e = this.engine;
    const availIn = e.u32(this.memory.strm + ZS.availIn);
    let next = availIn > 0 ? e.u32(this.memory.strm + ZS.nextIn) : 0;
    if (this.gzipIdBytesRead === 0) {
      if (next === 0) return;
      if (e.heap()[next] !== GZIP_HEADER_ID1) {
        this.mode = INFLATE;
        return;
      }
      this.gzipIdBytesRead = 1;
      next++;
      if (availIn === 1) return;
    } else if (this.gzipIdBytesRead !== 1) {
      check(false, 'invalid number of gzip magic number bytes read');
    }
    if (next === 0) return;
    if (e.heap()[next] === GZIP_HEADER_ID2) {
      this.gzipIdBytesRead = 2;
      this.mode = GUNZIP;
    } else {
      this.mode = INFLATE;
    }
  }

  private errorForMessage(message: string): CompressionError {
    const msg =
      this.memory.strm === 0
        ? null
        : this.engine.cstring(this.engine.u32(this.memory.strm + ZS.msg));
    return {
      message: msg ?? message,
      code: ZLIB_ERROR_CODES[this.err] ?? 'Z_UNKNOWN_ERROR',
      err: this.err,
    };
  }

  private getErrorInfo(): CompressionError | null {
    switch (this.err) {
      case Z_OK:
      case Z_BUF_ERROR:
        if (this.engine.u32(this.memory.strm + ZS.availOut) !== 0 && this.flush === Z_FINISH)
          return this.errorForMessage('unexpected end of file');
        return null;
      case Z_STREAM_END:
        return null;
      case Z_NEED_DICT:
        return this.errorForMessage(
          byteLengthOf(this.dictionary) === 0 ? 'Missing dictionary' : 'Bad dictionary',
        );
      default:
        return this.errorForMessage('Zlib error');
    }
  }

  resetStream(): CompressionError | null {
    const firstInitCall = this.initZlib();
    if (firstInitCall && this.err !== Z_OK)
      return this.errorForMessage('Failed to init stream before reset');
    this.err = Z_OK;
    const x = this.engine.x;
    switch (this.mode) {
      case DEFLATE:
      case DEFLATERAW:
      case GZIP:
        this.err = x.deflateReset(this.memory.strm);
        break;
      case INFLATE:
      case INFLATERAW:
      case GUNZIP:
        this.err = x.inflateReset(this.memory.strm);
        break;
    }
    if (this.err !== Z_OK) return this.errorForMessage('Failed to reset stream');
    return this.setDictionary();
  }

  setParams(level: number, strategy: number): CompressionError | null {
    const firstInitCall = this.initZlib();
    if (firstInitCall && this.err !== Z_OK)
      return this.errorForMessage('Failed to init stream before set parameters');
    this.err = Z_OK;
    if (this.mode === DEFLATE || this.mode === DEFLATERAW) {
      // deflateParams may deflate(Z_BLOCK) into next_out: Node's points into the last `out`.
      const e = this.engine;
      const room = !this.out ? 0 : e.malloc(max(e.u32(this.memory.strm + ZS.availOut), 1));
      try {
        e.setU32(this.memory.strm + ZS.nextOut, room);
        this.err = e.x.deflateParams(this.memory.strm, level, strategy);
        if (this.out)
          this.copyOut(room, e.u32(this.memory.strm + ZS.nextOut), apply(deref, this.out, []));
      } finally {
        if (room !== 0) e.free(room);
        e.setU32(this.memory.strm + ZS.nextOut, 0);
      }
    }
    if (this.err !== Z_OK && this.err !== Z_BUF_ERROR)
      return this.errorForMessage('Failed to set parameters');
    return null;
  }

  private initZlib(): boolean {
    if (this.mode === NONE || this.memory.mode !== NONE) return false;
    this.stream();
    if (byteLengthOf(this.dictionary) > 0) this.dictionaryAddress(); // a WasmMemoryError here leaves zlib untouched
    const x = this.engine.x;
    switch (this.mode) {
      case DEFLATE:
      case GZIP:
      case DEFLATERAW:
        this.err = x.deflateInit2_(
          this.memory.strm,
          this.level,
          Z_DEFLATED,
          this.windowBits,
          this.memLevel,
          this.strategy,
          this.engine.version,
          Z_STREAM_SIZE,
        );
        break;
      case INFLATE:
      case GUNZIP:
      case INFLATERAW:
      case UNZIP:
        this.err = x.inflateInit2_(
          this.memory.strm,
          this.windowBits,
          this.engine.version,
          Z_STREAM_SIZE,
        );
        break;
      default:
        check(false, 'unreachable mode in init');
    }
    if (this.err !== Z_OK) {
      this.dictionary = new Uint8Array(0);
      this.mode = NONE;
      return true;
    }
    this.setDictionary(); // InitZlib ignores the result: err_ stays set, the write reports it
    this.memory.mode = this.mode;
    return true;
  }

  private setDictionary(): CompressionError | null {
    if (byteLengthOf(this.dictionary) === 0) return null;
    this.err = Z_OK;
    switch (this.mode) {
      case DEFLATE:
      case DEFLATERAW:
        this.err = this.setEngineDictionary('deflate');
        break;
      case INFLATERAW:
        // Other inflate modes set it when inflate() returns Z_NEED_DICT.
        this.err = this.setEngineDictionary('inflate');
        break;
    }
    if (this.err !== Z_OK) return this.errorForMessage('Failed to set dictionary');
    return null;
  }

  private setEngineDictionary(kind: 'deflate' | 'inflate'): number {
    const e = this.engine;
    const ptr = this.dictionaryAddress();
    return kind === 'deflate'
      ? e.x.deflateSetDictionary(this.memory.strm, ptr, byteLengthOf(this.dictionary))
      : e.x.inflateSetDictionary(this.memory.strm, ptr, byteLengthOf(this.dictionary));
  }
}
