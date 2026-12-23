import { NotImplementedError } from '@riftydev/io';
import { invalidCallback } from '../internal/node-received.ts';
import { Buffer } from './buffer.ts';
import { cryptoCiphers } from './crypto-ciphers.ts';
import { constants } from './crypto-constants.ts';
import { DeprecatedHash, DeprecatedHmac, createHash, createHmac, hash } from './crypto-hash.ts';
import { cryptoKeys, timingSafeEqual } from './crypto-keys.ts';
import { cryptoProvider } from './crypto-provider.ts';
import { deferDraw, deferFill, takeCachedDraw } from './crypto-random-cache.ts';

// Largest `randomBytes` size Node accepts (INT32_MAX); larger throws ERR_OUT_OF_RANGE.
// Web Crypto's `getRandomValues` cap is 65536 bytes/call: the fill core below chunks.
// Node random sources do not follow a guest replacement of globalThis.crypto.
const platformCrypto = globalThis.crypto;
const platformRandom = platformCrypto?.getRandomValues.bind(platformCrypto);
const platformUuid = platformCrypto?.randomUUID.bind(platformCrypto);
function randomView(view: Uint8Array): void {
  if (!platformRandom) throw new NotImplementedError('crypto.getRandomValues');
  platformRandom(view);
}

const MAX_RANDOM_BYTES = 2 ** 31 - 1;
const MAX_RANDOM_CHUNK = 65536;

/**
 * Fill `view` with CSPRNG bytes, chunked under the Web Crypto 65536-byte
 * `getRandomValues` ceiling so sizes Node allows (but the browser API rejects)
 * still succeed. Shared by every sync/async random surface.
 */
function fillRandom(view: ArrayBufferView): void {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  for (let off = 0; off < bytes.length; off += MAX_RANDOM_CHUNK) {
    randomView(bytes.subarray(off, Math.min(off + MAX_RANDOM_CHUNK, bytes.length)));
  }
}

function outOfRange(name: string, expected: string, value: unknown): RangeError {
  const e = new RangeError(
    `The value of "${name}" is out of range. It must be ${expected}. Received ${String(value)}`,
  );
  (e as RangeError & { code: string }).code = 'ERR_OUT_OF_RANGE';
  return e;
}

function invalidArgType(name: string, expected: string, value: unknown): TypeError {
  const e = new TypeError(
    `The "${name}" argument must be ${expected}. Received type ${typeof value} (${String(value)})`,
  );
  (e as TypeError & { code: string }).code = 'ERR_INVALID_ARG_TYPE';
  return e;
}

// Floor + range-validate a `randomBytes`/`randomFill` size like Node: non-integer
// truncates (`randomBytes(1.5).length === 1`), out-of-range throws ERR_OUT_OF_RANGE.
function validateByteSize(size: number): number {
  // Node shape: a non-number is ERR_INVALID_ARG_TYPE, but `NaN` (which IS a
  // number) and out-of-range values are ERR_OUT_OF_RANGE. The range check runs
  // on the RAW value (before truncation) so a negative fraction like `-0.5`
  // throws — `Math.trunc(-0.5)` is `-0`, which would slip a post-trunc `< 0` test.
  if (typeof size !== 'number') {
    throw invalidArgType('size', 'of type number', size);
  }
  if (Number.isNaN(size) || size < 0 || size > MAX_RANDOM_BYTES) {
    throw outOfRange('size', `>= 0 && <= ${MAX_RANDOM_BYTES}`, size);
  }
  return Math.trunc(size);
}

// Floor + window-validate a `randomFill`/`randomFillSync` offset/size like Node:
// `buf` must be an ArrayBufferView OR a raw `ArrayBuffer` — Node accepts BOTH for
// randomFill (UNLIKE `hash`, which rejects a raw `ArrayBuffer`); anything else is
// ERR_INVALID_ARG_TYPE. offset/size floor non-integers but throw ERR_OUT_OF_RANGE
// for NaN/negative/out-of-window. Range checks run on the RAW values; truncation
// (Node's `>>> 0`) happens after.
function resolveFillWindow(
  buf: unknown,
  offset: number,
  size: number | undefined,
): { offset: number; size: number } {
  const isView = ArrayBuffer.isView(buf);
  if (!isView && !(buf instanceof ArrayBuffer)) {
    throw invalidArgType('buf', 'an instance of ArrayBuffer, Buffer, TypedArray, or DataView', buf);
  }
  const length = isView ? (buf as ArrayBufferView).byteLength : (buf as ArrayBuffer).byteLength;
  if (typeof offset !== 'number') throw invalidArgType('offset', 'of type number', offset);
  if (Number.isNaN(offset) || offset < 0 || offset > length) {
    throw outOfRange('offset', `>= 0 && <= ${length}`, offset);
  }
  const off = Math.trunc(offset);
  if (size === undefined) return { offset: off, size: length - off };
  if (typeof size !== 'number') throw invalidArgType('size', 'of type number', size);
  if (Number.isNaN(size) || size < 0 || size > MAX_RANDOM_BYTES) {
    throw outOfRange('size', `>= 0 && <= ${MAX_RANDOM_BYTES}`, size);
  }
  if (size + off > length) {
    throw outOfRange('size + offset', `<= ${length}`, size + off);
  }
  return { offset: off, size: Math.trunc(size) };
}

// Build the Uint8Array fill window over either an ArrayBufferView (honouring its
// own byteOffset) or a raw ArrayBuffer. Shared by sync + async randomFill.
function fillTargetView(
  buf: ArrayBufferView | ArrayBuffer,
  offset: number,
  size: number,
): Uint8Array {
  return ArrayBuffer.isView(buf)
    ? new Uint8Array(buf.buffer, buf.byteOffset + offset, size)
    : new Uint8Array(buf, offset, size);
}

export function randomBytes(size: number): Buffer;
export function randomBytes(size: number, callback: (err: Error | null, buf: Buffer) => void): void;
export function randomBytes(
  size: number,
  callback?: (err: Error | null, buf: Buffer) => void,
): Buffer | undefined {
  // Size is validated synchronously in BOTH forms (Node throws, never `cb(err)`).
  const len = validateByteSize(size);
  if (callback === undefined) {
    const buf = Buffer.alloc(len);
    fillRandom(buf);
    return buf;
  }
  if (typeof callback !== 'function') throw invalidCallback(callback);
  deferFill(len, () => {
    const buf = Buffer.alloc(len);
    fillRandom(buf);
    callback(null, buf);
  });
}

export function randomFillSync<T extends Uint8Array>(buf: T, offset = 0, size?: number): T {
  const win = resolveFillWindow(buf, offset, size);
  fillRandom(fillTargetView(buf, win.offset, win.size));
  return buf;
}

/**
 * Async `randomFill(buf[, offset][, size], callback)` (Node v7.10). Reuses the
 * sync fill then defers `cb(null, buf)` — pairs with `randomBytes`'s callback
 * overload over the shared microtask seam.
 */
export function randomFill<T extends Uint8Array>(
  buf: T,
  offsetOrCb: number | ((err: Error | null, buf: T) => void),
  sizeOrCb?: number | ((err: Error | null, buf: T) => void),
  cb?: (err: Error | null, buf: T) => void,
): void {
  let offset = 0;
  let size: number | undefined;
  let callback: ((err: Error | null, buf: T) => void) | undefined;
  if (typeof offsetOrCb === 'function') {
    callback = offsetOrCb;
  } else {
    offset = offsetOrCb;
    if (typeof sizeOrCb === 'function') {
      callback = sizeOrCb;
    } else {
      size = sizeOrCb;
      callback = cb;
    }
  }
  if (typeof callback !== 'function') {
    throw invalidArgType('callback', 'of type function', callback);
  }
  // Window is validated SYNCHRONOUSLY (Node throws here, never `cb(err)`); only
  // the fill itself is deferred over the shared microtask seam.
  const win = resolveFillWindow(buf, offset, size);
  const fn = callback;
  deferFill(win.size, () => {
    fillRandom(fillTargetView(buf, win.offset, win.size));
    fn(null, buf);
  });
}

// `randomInt` reads a 48-bit uniform draw; RAND_MAX is the largest value (2^48-1)
// and also the largest range Node allows (`max - min <= RAND_MAX`).
const RAND_MAX = 2 ** 48 - 1;

function random48(): number {
  const b = new Uint8Array(6);
  randomView(b);
  return (
    b[0]! * 2 ** 40 + b[1]! * 2 ** 32 + b[2]! * 2 ** 24 + b[3]! * 2 ** 16 + b[4]! * 2 ** 8 + b[5]!
  );
}

/**
 * Uniform integer in `[0, range)` via rejection sampling — discard the biased
 * tail above `floor(2^48 / range) * range` so there is no modulo bias near
 * power-of-two-adjacent ranges. `range <= RAND_MAX` keeps the window non-empty.
 */
function sampleBelow(range: number): number {
  const N = 2 ** 48;
  const limit = N - (N % range);
  for (;;) {
    const v = random48();
    if (v < limit) return v % range;
  }
}

export function randomInt(max: number): number;
export function randomInt(min: number, max: number): number;
export function randomInt(max: number, callback: (err: undefined, value: number) => void): void;
export function randomInt(
  min: number,
  max: number,
  callback: (err: undefined, value: number) => void,
): void;
export function randomInt(
  arg1: number,
  arg2?: number | ((err: undefined, value: number) => void),
  arg3?: (err: undefined, value: number) => void,
): number | undefined {
  let min: number;
  let max: number;
  let callback: ((err: undefined, value: number) => void) | undefined;
  if (typeof arg2 === 'function') {
    min = 0;
    max = arg1;
    callback = arg2;
  } else if (arg2 === undefined) {
    min = 0;
    max = arg1;
  } else {
    min = arg1;
    max = arg2;
    callback = arg3;
  }
  // Validate synchronously in BOTH forms (Node throws, never `cb(err)`).
  if (!Number.isSafeInteger(min)) throw invalidArgType('min', 'a safe integer', min);
  if (!Number.isSafeInteger(max)) throw invalidArgType('max', 'a safe integer', max);
  if (max <= min) {
    throw outOfRange('max', `greater than the value of "min" (${min})`, max);
  }
  const range = max - min;
  if (range > RAND_MAX) {
    throw outOfRange('max - min', `<= ${RAND_MAX}`, range);
  }
  const cached = takeCachedDraw(callback === undefined);
  if (callback === undefined) return min + sampleBelow(range);
  const fn = callback;
  const base = min;
  deferDraw(cached, () => fn(undefined, base + sampleBelow(range)));
}

export function randomUUID(): string {
  if (!platformUuid) throw new NotImplementedError('crypto.randomUUID');
  return platformUuid();
}

// Node 17+ exposes the Web Crypto `getRandomValues` directly on
// `node:crypto`. Vite uses it during config hashing.
export function getRandomValues<T extends ArrayBufferView>(view: T): T {
  randomView(view as unknown as Uint8Array);
  return view;
}

export { constants };

const cryptoModule = {
  constants,
  createHash,
  createHmac,
  hash,
  randomBytes,
  randomFill,
  randomFillSync,
  randomInt,
  randomUUID,
  getRandomValues,
  ...cryptoProvider,
  webcrypto: platformCrypto,
  subtle: platformCrypto?.subtle,
  timingSafeEqual,
  ...cryptoKeys,
  ...cryptoCiphers,
  Hash: DeprecatedHash,
  Hmac: DeprecatedHmac,
};

const roGetter = (fn: () => unknown): PropertyDescriptor => ({
  get() {
    return fn();
  },
  enumerable: true,
  configurable: false,
});
Object.defineProperties(cryptoModule, {
  webcrypto: roGetter(() => platformCrypto),
  subtle: roGetter(() => platformCrypto?.subtle),
});

export default cryptoModule;
