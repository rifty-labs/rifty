/**
 * ADR-0573: one instance of `zlib.wasm` (Node v24.16.0 deps/zlib, generated/) and checked access to
 * its linear memory. Exports are i32: pointers ≥ 2 GiB come back negative (`>>> 0`); any call may
 * grow memory and detach views, so every access builds a fresh view.
 */

import { byteLengthOf } from '@riftydev/io/internal';
import { ZlibContext } from './context';
import { realm } from './realm';
import { WasmMemoryError } from './wasm-memory';

const {
  DataView,
  Error,
  Heap,
  Instance,
  Module,
  apply,
  exportsOf,
  fromCharCode,
  getUint32,
  max,
  memoryBufferOf,
  setUint32,
  toString,
} = realm;

interface ZlibExports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  malloc(size: number): number;
  free(ptr: number): void;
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

/** `zlib.wasm` did not compile or instantiate: no fallback engine exists. */
export class ZlibEngineError extends Error {
  constructor(cause: unknown) {
    super(`zlib.wasm failed to load: ${cause instanceof Error ? cause.message : toString(cause)}`, {
      cause,
    });
    this.name = 'ZlibEngineError';
  }
}

export class ZlibEngine {
  readonly x: ZlibExports;
  /** `zlibVersion()` — the pointer deflateInit2_/inflateInit2_ check against. */
  readonly version: number;

  /** `source`: the module's bytes, or a function that returns it compiled (`zlibModule`). */
  constructor(source: Uint8Array | (() => WebAssembly.Module)) {
    try {
      const module =
        typeof source === 'function' ? source() : new Module(source as Uint8Array<ArrayBuffer>);
      this.x = apply(exportsOf, new Instance(module, {}), []) as unknown as ZlibExports;
      this.x._initialize();
    } catch (cause) {
      throw new ZlibEngineError(cause);
    }
    this.version = this.x.zlibVersion();
  }

  /** The state of one handle. */
  context(mode: number): ZlibContext {
    return new ZlibContext(this, mode);
  }

  /** Never 0: an exhausted wasm space is a loud WasmMemoryError, not a write at address 0. */
  malloc(size: number): number {
    const ptr = this.x.malloc(size) >>> 0;
    if (ptr === 0) throw new WasmMemoryError(size);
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
    return new Heap(apply(memoryBufferOf, this.x.memory, []));
  }

  u32(ptr: number): number {
    return apply(getUint32, new DataView(apply(memoryBufferOf, this.x.memory, [])), [ptr, true]);
  }

  setU32(ptr: number, value: number): void {
    apply(setUint32, new DataView(apply(memoryBufferOf, this.x.memory, [])), [ptr, value, true]);
  }

  /** NUL-terminated Latin-1 string (zlib's messages are ASCII), or null at address 0. */
  cstring(ptr: number): string | null {
    if (ptr === 0) return null;
    const heap = this.heap();
    let end = ptr;
    while (heap[end] !== 0) end++;
    return apply(fromCharCode, undefined, heap.subarray(ptr, end));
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
