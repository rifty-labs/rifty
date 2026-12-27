/**
 * Where a context meets the caller's buffers (ADR-0573 §1): a write's input is copied in when it is
 * called, its output copied out when it ends. C points into both instead.
 */
import { bufferOf, byteLengthOf, byteOffsetOf } from '@riftydev/io/internal';
import type { CompressionError, OutputMemory } from './context';
import { type WasmEngine, WasmMemoryError } from './engine';

const { Uint8Array } = globalThis;
const { apply } = Reflect;
const { min } = Math;
const { set } = Uint8Array.prototype;

/** What the handle drives: `node_zlib.cc`'s `CompressionContext` template parameter. */
export interface CompressionContext {
  /** Holds only wasm state: what a finalizer frees for a dropped handle. */
  readonly memory: { release(): void };
  /** Throws where the engine's file does not load. */
  readonly engine: WasmEngine;
  /** `run`'s value; a failed port allocation (WasmMemoryError) is the codec's own memory error. */
  guarded<T>(run: () => T): T | CompressionError;
  snapshot(bytes: Uint8Array | null): number;
  /** SetBuffers + SetFlush + DoThreadPoolWork + GetErrorInfo. */
  work(flush: number, inPtr: number, inLen: number, out: OutputMemory): CompressionError | null;
  writeResult(result: Uint32Array): void;
  resetStream(): CompressionError | null;
  setParams(level: number, strategy: number): CompressionError | null;
  close(): void;
}

export abstract class CallerMemory {
  abstract readonly memory: { input: number };
  abstract readonly engine: WasmEngine;
  /** Only one operation's continuation writes reuse the unconsumed input snapshot. */
  private input = { buffer: null as ArrayBufferLike | null, start: 0, end: 0, next: -1 };
  /** Where in the caller's `out` the next output byte goes (next_out, in JS). */
  protected cursor = 0;

  protected abstract memoryError(): CompressionError;

  guarded<T>(run: () => T): T | CompressionError {
    try {
      return run();
    } catch (e) {
      if (e instanceof WasmMemoryError) return this.memoryError();
      throw e;
    }
  }

  /** The snapshot's memory is gone: no pointer into it may stay. */
  protected inputFreed(): void {}

  protected dropInput(): void {
    if (this.memory.input === 0) return;
    this.engine.free(this.memory.input);
    this.memory.input = 0;
    this.forgetInput();
    this.inputFreed();
  }

  protected forgetInput(): void {
    this.input.buffer = null;
  }

  /** Input address, or zero for a null pointer. May throw WasmMemoryError. */
  snapshot(bytes: Uint8Array | null): number {
    if (bytes === null || byteLengthOf(bytes) === 0) {
      this.dropInput();
      return 0;
    }
    const c = this.input;
    const buffer = bufferOf(bytes);
    const start = byteOffsetOf(bytes);
    const end = start + byteLengthOf(bytes);
    if (this.memory.input !== 0 && c.buffer === buffer && start === c.next && end === c.end)
      return this.memory.input + (start - c.start);
    const ptr = this.engine.copyIn(bytes);
    this.dropInput();
    this.memory.input = ptr;
    this.input = { buffer, start, end, next: -1 };
    return ptr;
  }

  /** After a write whose input ended at `inEnd`: its last `availIn` bytes stay for a continuation. */
  protected keepRest(inEnd: number, availIn: number): void {
    if (availIn === 0) this.dropInput();
    else if (this.memory.input !== 0)
      this.input.next = this.input.start + (inEnd - this.memory.input) - availIn;
  }

  /** Bytes [from, to) of a temporary out → the caller's `out` at the cursor. */
  protected copyOut(from: number, to: number, buffer?: ArrayBufferLike): void {
    if (!buffer || to <= from) return;
    let view: Uint8Array;
    try {
      view = new Uint8Array(buffer);
    } catch {
      return; // transferred
    }
    // Shrunk since: C writes on past the new end, seen only if the buffer grows again (declared).
    const visible = min(to - from, byteLengthOf(view) - this.cursor);
    if (visible > 0)
      apply(set, view, [this.engine.heap().subarray(from, from + visible), this.cursor]);
    this.cursor += to - from;
  }
}
