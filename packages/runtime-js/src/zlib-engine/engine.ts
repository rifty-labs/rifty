/**
 * ADR-0573: one instance of `zlib.wasm` or `brotli.wasm` (Node v24.16.0 deps/zlib and deps/brotli,
 * generated/) and checked access to its linear memory. Exports are i32: pointers ≥ 2 GiB come back
 * negative (`>>> 0`); any call may grow memory and detach views, so every access builds a fresh view.
 */

import { byteLengthOf } from '@riftydev/io/internal';

const { DataView, Error, RangeError, String, Uint8Array } = globalThis;
const { Module, Instance, Memory } = WebAssembly;
const { apply } = Reflect;
const { max } = Math;
const { fromCharCode } = String;
const { getUint32, setUint32 } = DataView.prototype;
// Private heap views use the realm's original typed-array methods.
class Heap extends Uint8Array {}
Object.defineProperty(Heap, Symbol.species, { value: Uint8Array });
for (const key of ['set', 'subarray'] as const) {
  Object.defineProperty(Heap.prototype, key, { value: Uint8Array.prototype[key], writable: true });
}
const exportsOf = Object.getOwnPropertyDescriptor(Instance.prototype, 'exports')?.get as (
  this: WebAssembly.Instance,
) => WebAssembly.Exports;
const bufferOf = Object.getOwnPropertyDescriptor(Memory.prototype, 'buffer')?.get as (
  this: WebAssembly.Memory,
) => ArrayBuffer;

interface EngineExports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  malloc(size: number): number;
  free(ptr: number): void;
}

interface ZlibExports extends EngineExports {
  zlibVersion(): number;
  deflateInit2_(
    strm: number,
    level: number,
    method: number,
    windowBits: number,
    memLevel: number,
    strategy: number,
    version: number,
    streamSize: number,
  ): number;
  inflateInit2_(strm: number, windowBits: number, version: number, streamSize: number): number;
  deflate(strm: number, flush: number): number;
  inflate(strm: number, flush: number): number;
  deflateEnd(strm: number): number;
  inflateEnd(strm: number): number;
  deflateReset(strm: number): number;
  inflateReset(strm: number): number;
  deflateParams(strm: number, level: number, strategy: number): number;
  deflateSetDictionary(strm: number, dict: number, length: number): number;
  inflateSetDictionary(strm: number, dict: number, length: number): number;
  crc32(crc: number, buf: number, length: number): number;
}

/** `availIn`, `nextIn`, `availOut`, `nextOut` are addresses of in/out arguments. */
interface BrotliExports extends EngineExports {
  BrotliEncoderCreateInstance(alloc: 0, free: 0, opaque: 0): number;
  BrotliEncoderDestroyInstance(state: number): void;
  BrotliEncoderSetParameter(state: number, key: number, value: number): number;
  BrotliEncoderPrepareDictionary(
    type: number,
    size: number,
    data: number,
    quality: number,
    alloc: 0,
    free: 0,
    opaque: 0,
  ): number;
  BrotliEncoderDestroyPreparedDictionary(dictionary: number): void;
  BrotliEncoderAttachPreparedDictionary(state: number, dictionary: number): number;
  BrotliEncoderCompressStream(
    state: number,
    op: number,
    availIn: number,
    nextIn: number,
    availOut: number,
    nextOut: number,
    total: 0,
  ): number;
  /** An allocation of this state failed, at any call (`generate-zlib-wasm.mjs`). */
  rifty_encoder_out_of_memory(state: number): number;
  BrotliDecoderCreateInstance(alloc: 0, free: 0, opaque: 0): number;
  BrotliDecoderDestroyInstance(state: number): void;
  BrotliDecoderSetParameter(state: number, key: number, value: number): number;
  BrotliDecoderAttachDictionary(state: number, type: number, size: number, data: number): number;
  BrotliDecoderDecompressStream(
    state: number,
    availIn: number,
    nextIn: number,
    availOut: number,
    nextOut: number,
    total: 0,
  ): number;
  BrotliDecoderGetErrorCode(state: number): number;
  BrotliDecoderErrorString(code: number): number;
}

/** The module did not compile or instantiate: no fallback engine exists. */
export class ZlibEngineError extends Error {
  constructor(file: string, cause: unknown) {
    super(`${file} failed to load: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
    this.name = 'ZlibEngineError';
  }
}

/** The engine's 4 GiB wasm32 space is exhausted: `malloc` returned 0. */
export class WasmMemoryError extends RangeError {
  constructor(file: string, size: number) {
    super(`${file}: malloc(${size}) failed: wasm memory exhausted`);
    this.name = 'RangeError';
  }
}

/** wasm32 z_stream: 14 × 4 bytes. */
export const Z_STREAM_SIZE = 56;
/** z_stream field offsets (zlib.h order). */
export const ZS = {
  nextIn: 0,
  availIn: 4,
  nextOut: 12,
  availOut: 16,
  msg: 24,
} as const;

export class WasmEngine<X extends EngineExports = EngineExports> {
  readonly x: X;
  private readonly file: string;

  /** `source`: the module's bytes, or a function that returns it compiled (`zlibModule`). */
  constructor(file: string, source: Uint8Array | (() => WebAssembly.Module)) {
    this.file = file;
    try {
      const module =
        typeof source === 'function' ? source() : new Module(source as Uint8Array<ArrayBuffer>);
      this.x = apply(exportsOf, new Instance(module, {}), []) as unknown as X;
      this.x._initialize();
    } catch (cause) {
      throw new ZlibEngineError(file, cause);
    }
  }

  /** Never 0: an exhausted wasm space is a loud WasmMemoryError, not a write at address 0. */
  malloc(size: number): number {
    const ptr = this.x.malloc(size) >>> 0;
    if (ptr === 0) throw new WasmMemoryError(this.file, size);
    return ptr;
  }

  free(ptr: number): void {
    this.x.free(ptr);
  }

  /** Copy bytes into a fresh allocation (≥ 1 byte, so an empty input still has an address). */
  copyIn(bytes: Uint8Array): number {
    const ptr = this.malloc(max(byteLengthOf(bytes), 1));
    this.heap().set(bytes, ptr);
    return ptr;
  }

  heap(): Uint8Array {
    return new Heap(apply(bufferOf, this.x.memory, []));
  }

  u32(ptr: number): number {
    return apply(getUint32, new DataView(apply(bufferOf, this.x.memory, [])), [ptr, true]);
  }

  setU32(ptr: number, value: number): void {
    apply(setUint32, new DataView(apply(bufferOf, this.x.memory, [])), [ptr, value, true]);
  }

  /** NUL-terminated Latin-1 string (zlib's messages are ASCII), or null at address 0. */
  cstring(ptr: number): string | null {
    if (ptr === 0) return null;
    const heap = this.heap();
    let end = ptr;
    while (heap[end] !== 0) end++;
    return apply(fromCharCode, undefined, heap.subarray(ptr, end));
  }
}

export class ZlibEngine extends WasmEngine<ZlibExports> {
  /** `zlibVersion()` — the pointer deflateInit2_/inflateInit2_ check against. */
  readonly version: number;

  constructor(source: Uint8Array | (() => WebAssembly.Module)) {
    super('zlib.wasm', source);
    this.version = this.x.zlibVersion();
  }

  crc32(bytes: Uint8Array, value: number): number {
    const ptr = this.copyIn(bytes);
    try {
      return this.x.crc32(value, ptr, byteLengthOf(bytes)) >>> 0;
    } finally {
      this.free(ptr);
    }
  }
}

export class BrotliEngine extends WasmEngine<BrotliExports> {
  constructor(source: Uint8Array | (() => WebAssembly.Module)) {
    super('brotli.wasm', source);
    // zlib.wasm loads the same way: a mixed-up file is named here, not at its first missing export.
    if (this.x.BrotliDecoderCreateInstance === undefined)
      throw new ZlibEngineError('brotli.wasm', 'another file');
  }
}
