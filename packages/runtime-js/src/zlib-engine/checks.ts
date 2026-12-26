/**
 * What a call to the handle checks before `zlib.wasm` is read (`handle.ts`), shared with the context
 * inside that file: Node's `CHECK`s of src/node_zlib.cc v24.16.0 (Node.js contributors, MIT:
 * generated/LICENSE), which abort the process there and throw here.
 */
import { bufferOf, byteLengthOf, byteOffsetOf, nativeViewBytes } from '@riftydev/io/internal';
import { realm } from './realm';

const { Error, Uint8Array } = realm;

export const Z_FINISH = 4;
export const Z_BLOCK = 5;
/** node_zlib_mode */
export const [NONE, DEFLATE, INFLATE, GZIP, GUNZIP, DEFLATERAW, INFLATERAW, UNZIP] = [
  0, 1, 2, 3, 4, 5, 6, 7,
];

export function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(`zlib handle: ${what}`);
}

export interface CompressionError {
  message: string;
  code: string;
  err: number;
}

/**
 * A buffer whose ArrayBuffer was transferred away reads, as in Node, as length 0 and a null pointer.
 * Where Node's bounds CHECK then fails (`off + len > 0`) it aborts the process; the port reports
 * zlib's `Z_STREAM_ERROR` through the error channel instead (declared, memory model).
 */
export const DETACHED_ERROR: CompressionError = {
  message: 'stream error',
  code: 'Z_STREAM_ERROR',
  err: -2,
};

/** V8's Uint32Value / Int32Value: ToNumber (a BigInt or Symbol throws TypeError), then wrap. */
export const u32 = (v: unknown): number => +(v as number) >>> 0;
export const i32 = (v: unknown): number => +(v as number) | 0;

/**
 * The one entry for a caller's buffer (input, output, dictionary, crc32 data, writeResult): its
 * bytes as Node's Buffer::Data/Length see them — never its elements; a transferred-away
 * (detached) ArrayBuffer is length 0 and a null pointer.
 */
export function nodeBytes(view: ArrayBufferView): { bytes: Uint8Array; detached: boolean } {
  try {
    return {
      bytes: nativeViewBytes(view),
      detached: false,
    };
  } catch {
    return { bytes: new Uint8Array(0), detached: true };
  }
}

/** Buffer::Data is NULL for an empty fixed-length (or detached) buffer, not a resizable/growable one. */
function isNullData(buffer: ArrayBufferLike): boolean {
  const b = buffer as ArrayBufferLike & { resizable?: boolean; growable?: boolean };
  return byteLengthOf(new Uint8Array(b)) === 0 && !b.resizable && !b.growable;
}

/**
 * [off, off + len) of a caller's buffer under Node's bounds CHECK; null where that CHECK fails on a
 * detached buffer (Node aborts; the port reports DETACHED_ERROR). A live buffer out of bounds
 * fails `check`, as Node's CHECK does.
 */
export function windowOf(view: ArrayBufferView, off: number, len: number, what: string) {
  const { bytes, detached } = nodeBytes(view);
  if (detached && off + len > 0) return null;
  check(off + len <= byteLengthOf(bytes), `${what} out of bounds`);
  return new Uint8Array(bufferOf(bytes), byteOffsetOf(bytes) + off, len);
}

/** What C holds of `out` from the call on. A view's own offset and length follow a later resize. */
export interface OutputMemory {
  buffer: ArrayBufferLike;
  offset: number;
  length: number;
  isNull: boolean;
}

export function outputMemory(bytes: Uint8Array): OutputMemory {
  const buffer = bufferOf(bytes);
  return {
    buffer,
    offset: byteOffsetOf(bytes),
    length: byteLengthOf(bytes),
    isNull: isNullData(buffer),
  };
}
