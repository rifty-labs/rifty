/**
 * ADR-0573: one instance of `zlib.wasm` or `brotli.wasm` (Node v24.16.0 deps/zlib and deps/brotli,
 * generated/) and checked access to its linear memory. Exports are i32: pointers ≥ 2 GiB come back
 * negative (`>>> 0`); any call may grow memory and detach views, so every access builds a fresh view.
 */
import { byteLengthOf } from '@riftydev/io/internal';
import { realm } from './realm';

const {
  DataView,
  Error,
  Heap,
  Instance,
  Module,
  RangeError,
  apply,
  exportsOf,
  fromCharCode,
  getUint32,
  max,
  memoryBufferOf,
  setUint32,
  toString,
} = realm;

export interface EngineExports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  malloc(size: number): number;
  free(ptr: number): void;
}

/** The module did not compile or instantiate: no fallback engine exists. */
export class ZlibEngineError extends Error {
  constructor(file: string, cause: unknown) {
    super(`${file} failed to load: ${cause instanceof Error ? cause.message : toString(cause)}`, {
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
}
