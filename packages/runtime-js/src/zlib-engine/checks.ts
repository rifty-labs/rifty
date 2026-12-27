/**
 * What a call to the handle checks before `zlib.wasm` or `brotli.wasm` is read (`handle.ts`), shared
 * with the contexts inside those files: Node's `CHECK`s of src/node_zlib.cc v24.16.0 (Node.js contributors, MIT:
 * generated/LICENSE), which abort the process there and throw here.
 */
import { NotImplementedError } from '@riftydev/io/errors';
import { bufferOf, byteLengthOf, byteOffsetOf, nativeViewBytes } from '@riftydev/io/internal';
import { realm } from './realm';

const { Error, Uint8Array } = realm;

export const Z_FINISH = 4;
export const Z_BLOCK = 5;
/** node_zlib_mode */
export const NONE = 0;
export const DEFLATE = 1;
export const INFLATE = 2;
export const GZIP = 3;
export const GUNZIP = 4;
export const DEFLATERAW = 5;
export const INFLATERAW = 6;
export const UNZIP = 7;
export const BROTLI_DECODE = 8;
export const BROTLI_ENCODE = 9;
const PARAM_QUALITY = 1;
const PARAM_LGWIN = 2;
const PARAM_LARGE_WINDOW = 6;
/** A Brotli parameter not given. */
export const UNSET = 0xffffffff;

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

/**
 * Qualities 10 and 11 keep 8 bytes a window position: 2 GiB at 2^28, more than wasm32 gives in one
 * piece (at 2^29 the size wraps to 0 and the encoder writes over its own memory).
 */
export function refuseWindow(params: Uint32Array): void {
  check(params.length > PARAM_LARGE_WINDOW, 'params');
  const quality = params[PARAM_QUALITY] as number;
  const window = params[PARAM_LGWIN] as number;
  const large = params[PARAM_LARGE_WINDOW] as number;
  if (large === UNSET || large === 0 || window === UNSET || (window | 0) < 28) return;
  if (quality !== UNSET && (quality | 0) < 10) return;
  throw new NotImplementedError(
    'zlib.BrotliCompress.BROTLI_PARAM_LGWIN',
    'a window of 2^28 bytes or more at quality 10 or 11 does not fit wasm32 memory; lower either',
  );
}
