/**
 * Binary wire codec shared by the isolate guest (`guest/web-crypto.ts`) and host
 * (`subtle-host.ts`) for `crypto.subtle` arguments, results, `CryptoKey` metadata/handles,
 * and sanitized errors (ADR-0625). Zero Node imports; every builtin is captured at load so
 * guest prototype tampering cannot hijack encoding or decoding.
 */

export const SUBTLE_OPS = [
  'encrypt',
  'decrypt',
  'sign',
  'verify',
  'digest',
  'generateKey',
  'deriveKey',
  'deriveBits',
  'importKey',
  'exportKey',
  'wrapKey',
  'unwrapKey',
  'getPublicKey',
  'encapsulateBits',
  'encapsulateKey',
  'decapsulateBits',
  'decapsulateKey',
] as const;

export type SubtleOp = (typeof SUBTLE_OPS)[number];

/** Max encoded request size, total in-flight bytes, retained key bytes, and `deriveBits` output bytes per call. */
export const MAX_SUBTLE_BYTES = 32 * 2 ** 20;
/** Max live `CryptoKey` handles held on the host per isolate call. */
export const MAX_SUBTLE_KEYS = 4096;
/** Max object/array nesting depth in subtle arguments or results. */
export const MAX_SUBTLE_DEPTH = 32;
/** Max total encoded/decoded values per wire message (prevents 1-byte-node DoS). */
export const MAX_SUBTLE_NODES = 65_536;
/** Max encoded argument bytes for synchronous `SubtleCrypto.supports`. */
export const MAX_SUBTLE_SUPPORTS_BYTES = 64 * 1024;
/** Max characters of a sanitized error message crossing host -> guest. */
const MAX_ERROR_MESSAGE_CHARS = 4096;
/** Max decimal chars emitted/accepted for `TAG_BIGINT` (prevents synchronous BigInt parse DoS). */
const MAX_BIGINT_WRITE_CHARS = 64;
const MAX_BIGINT_READ_CHARS = 128;

// Wire tags (little-endian).
const TAG_UNDEFINED = 0;
const TAG_NULL = 1;
const TAG_FALSE = 2;
const TAG_TRUE = 3;
const TAG_NUMBER = 4;
const TAG_LATIN1 = 5;
const TAG_UTF16 = 6;
const TAG_ARRAY_BUFFER = 7;
const TAG_UINT8_ARRAY = 8;
const TAG_DATA_VIEW = 9;
const TAG_SAB = 10;
const TAG_SAB_VIEW = 11;
const TAG_KEY_REF = 12;
const TAG_KEY_META = 13;
const TAG_ARRAY = 14;
const TAG_OBJECT = 15;
const TAG_BIGINT = 16;
const TAG_SYMBOL = 17;
const TAG_FUNCTION = 18;
const TAG_ERROR = 19;

const ERR_KIND_ERROR = 0;
const ERR_KIND_TYPE = 1;
const ERR_KIND_RANGE = 2;
const ERR_KIND_DOM = 3;

export type SubtleErrorKind = 'Error' | 'TypeError' | 'RangeError' | 'DOMException';

export interface EncodedCryptoKeyMeta {
  readonly id: number;
  readonly type: string;
  readonly extractable: boolean;
  readonly algorithm: unknown;
  readonly usages: readonly string[];
}

export interface EncodedSubtleError {
  readonly kind: SubtleErrorKind;
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly cause?: EncodedSubtleError;
}

// Primordials captured at module load.
type Fn = (...args: never[]) => unknown;
const { apply: reflectApply, ownKeys } = Reflect;
const { getPrototypeOf, getOwnPropertyDescriptor, hasOwn, defineProperty } = Object;
const { isArray } = Array;
const { fromCharCode } = String;
const charCodeAt = String.prototype.charCodeAt as Fn;
const stringSlice = String.prototype.slice as Fn;
const bigIntToString = BigInt.prototype.toString as Fn;
const BigIntCtor = BigInt;
const Uint8ArrayCtor = Uint8Array;
const Uint16ArrayCtor = Uint16Array;
const DataViewCtor = DataView;
const SymbolCtor = Symbol;
const WeakSetCtor = WeakSet;
const weakSetAdd = WeakSet.prototype.add as Fn;
const weakSetHas = WeakSet.prototype.has as Fn;
const uint8Set = Uint8Array.prototype.set as Fn;
const abByteLength = getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get as Fn;
const abDetached = getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get as
  | Fn
  | undefined;
const TypedArrayProto = getPrototypeOf(Uint8Array.prototype) as object;
const taTag = getOwnPropertyDescriptor(TypedArrayProto, Symbol.toStringTag)?.get as Fn;
const taBuffer = getOwnPropertyDescriptor(TypedArrayProto, 'buffer')?.get as Fn;
const taByteOffset = getOwnPropertyDescriptor(TypedArrayProto, 'byteOffset')?.get as Fn;
const taByteLength = getOwnPropertyDescriptor(TypedArrayProto, 'byteLength')?.get as Fn;
const dvBuffer = getOwnPropertyDescriptor(DataView.prototype, 'buffer')?.get as Fn;
const dvByteOffset = getOwnPropertyDescriptor(DataView.prototype, 'byteOffset')?.get as Fn;
const dvByteLength = getOwnPropertyDescriptor(DataView.prototype, 'byteLength')?.get as Fn;
const dvGetUint32 = DataView.prototype.getUint32 as Fn;
const dvGetUint16 = DataView.prototype.getUint16 as Fn;
const dvGetFloat64 = DataView.prototype.getFloat64 as Fn;
const utf16Chunk = new Uint16ArrayCtor(8192);
const utf16ChunkBuf = reflectApply(taBuffer, utf16Chunk, []) as ArrayBuffer;
const float64Buf = new Float64Array(1);
const float64Bytes = new Uint8Array(float64Buf.buffer);
const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Copy `len` bytes starting at `start` without invoking `SpeciesConstructor` (`slice`/`subarray`). */
function copyU8(src: Uint8Array, start: number, len: number): Uint8Array {
  const out = new Uint8ArrayCtor(len);
  if (len > 0) {
    const buf = reflectApply(taBuffer, src, []) as ArrayBuffer;
    const off = reflectApply(taByteOffset, src, []) as number;
    reflectApply(uint8Set, out, [new Uint8ArrayCtor(buf, off + start, len)]);
  }
  return out;
}

let sabCtor: SharedArrayBufferConstructor | undefined;
let sabByteLength: Fn | undefined;

/** Bind `SharedArrayBuffer` only when the realm permits it (ADR-0558 `allowSharedArrayBuffer`). */
export function bindSubtleSharedArrayBuffer(Ctor: SharedArrayBufferConstructor): void {
  sabCtor = Ctor;
  sabByteLength = getOwnPropertyDescriptor(Ctor.prototype, 'byteLength')?.get as Fn | undefined;
}

const limitBrands = new WeakSetCtor<object>();

/** Malformed wire bytes: what an honest encoder never emits. */
export class SubtleCodecMalformed extends Error {}

/** Bound exceeded while encoding/decoding (payload size, node count, nesting depth, cycle). */
export class SubtleCodecLimit extends RangeError {
  readonly code = 'ERR_ISOLATE_HOST_SUBTLE_LIMIT';
  constructor(message: string) {
    super(message);
    reflectApply(weakSetAdd, limitBrands, [this]);
  }
}

/** Primordial brand check for `SubtleCodecLimit` (immune to `Symbol.hasInstance` tampering). */
export function isSubtleCodecLimit(error: unknown): error is SubtleCodecLimit {
  return (
    typeof error === 'object' &&
    error !== null &&
    (reflectApply(weakSetHas, limitBrands, [error]) as boolean)
  );
}

function defineData(target: object, key: PropertyKey, value: unknown): void {
  defineProperty(target, key, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  } as PropertyDescriptor);
}

function tries(fn: Fn, self: unknown): boolean {
  try {
    reflectApply(fn, self, []);
    return true;
  } catch {
    return false;
  }
}

function isArrayBuffer(v: object): boolean {
  return tries(abByteLength, v);
}

function isSharedArrayBuffer(v: object): boolean {
  return sabByteLength !== undefined && tries(sabByteLength, v);
}

function isDetachedAb(ab: object): boolean {
  if (abDetached === undefined) return false;
  return reflectApply(abDetached, ab, []) as boolean;
}

class Writer {
  bytes: Uint8Array;
  at = 0;
  nodes = 0;
  binaryBytes = 0;
  readonly maxBytes: number;
  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
    this.bytes = new Uint8ArrayCtor(256);
  }
  countNode(): void {
    if (++this.nodes > MAX_SUBTLE_NODES)
      throw new SubtleCodecLimit(`SubtleCrypto value exceeds ${MAX_SUBTLE_NODES} nodes`);
  }
  room(n: number): void {
    if (n < 0 || this.at + n > this.maxBytes)
      throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${this.maxBytes} bytes`);
    const has = reflectApply(taByteLength, this.bytes, []) as number;
    if (this.at + n <= has) return;
    let size = has * 2;
    while (size < this.at + n) size *= 2;
    if (size > this.maxBytes) size = this.maxBytes;
    const grown = new Uint8ArrayCtor(size);
    reflectApply(uint8Set, grown, [this.bytes]);
    this.bytes = grown;
  }
  u8(v: number): void {
    this.room(1);
    this.bytes[this.at++] = v;
  }
  u32(v: number): void {
    this.room(4);
    const b = this.bytes;
    b[this.at++] = v & 255;
    b[this.at++] = (v >>> 8) & 255;
    b[this.at++] = (v >>> 16) & 255;
    b[this.at++] = v >>> 24;
  }
  f64(v: number): void {
    this.room(8);
    float64Buf[0] = v;
    for (let i = 0; i < 8; i++) this.bytes[this.at++] = float64Bytes[LITTLE ? i : 7 - i] as number;
  }
  rawBytes(tag: number, src: Uint8Array, len: number): void {
    this.binaryBytes += len;
    if (this.binaryBytes > MAX_SUBTLE_BYTES || this.at + 5 + len > this.maxBytes)
      throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${MAX_SUBTLE_BYTES} bytes`);
    this.u8(tag);
    this.u32(len);
    if (len > 0) {
      this.room(len);
      reflectApply(uint8Set, this.bytes, [src, this.at]);
      this.at += len;
    }
  }
  string(s: string): void {
    const n = s.length;
    let wide = false;
    for (let i = 0; i < n; i++) {
      if ((reflectApply(charCodeAt, s, [i]) as number) > 255) {
        wide = true;
        break;
      }
    }
    const byteLen = wide ? 2 * n : n;
    if (this.at + 5 + byteLen > this.maxBytes)
      throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${this.maxBytes} bytes`);
    this.u8(wide ? TAG_UTF16 : TAG_LATIN1);
    this.u32(n);
    this.room(byteLen);
    const b = this.bytes;
    for (let i = 0; i < n; i++) {
      const c = reflectApply(charCodeAt, s, [i]) as number;
      if (wide) {
        b[this.at++] = c & 255;
        b[this.at++] = c >>> 8;
      } else {
        b[this.at++] = c;
      }
    }
  }
  finish(): Uint8Array {
    // Exact buffer: isolated-vm copies a Uint8Array's entire backing store.
    return copyU8(this.bytes, 0, this.at);
  }
}

class Reader {
  readonly view: DataView;
  readonly bytes: Uint8Array;
  readonly buf: ArrayBuffer;
  readonly off: number;
  readonly len: number;
  at = 0;
  nodes = 0;
  binaryBytes = 0;
  constructor(bytes: Uint8Array, maxBytes: number) {
    const len = reflectApply(taByteLength, bytes, []) as number;
    if (len > maxBytes) throw new SubtleCodecMalformed('payload over bound');
    const buf = reflectApply(taBuffer, bytes, []) as ArrayBuffer;
    const off = reflectApply(taByteOffset, bytes, []) as number;
    this.bytes = bytes;
    this.buf = buf;
    this.off = off;
    this.len = len;
    this.view = new DataViewCtor(buf, off, len);
  }
  countNode(): void {
    if (++this.nodes > MAX_SUBTLE_NODES) throw new SubtleCodecMalformed('node count over bound');
  }
  need(n: number): void {
    if (n < 0 || n > this.len - this.at) throw new SubtleCodecMalformed('truncated');
  }
  u8(): number {
    this.need(1);
    return this.bytes[this.at++] as number;
  }
  u32(): number {
    this.need(4);
    const v = reflectApply(dvGetUint32, this.view, [this.at, true]) as number;
    this.at += 4;
    return v;
  }
  f64(): number {
    this.need(8);
    const v = reflectApply(dvGetFloat64, this.view, [this.at, true]) as number;
    this.at += 8;
    return v;
  }
  string(tag: number, maxChars?: number): string {
    const n = this.u32();
    if (maxChars !== undefined && n > maxChars) throw new SubtleCodecMalformed('bigint too large');
    const unit = tag === TAG_UTF16 ? 2 : 1;
    this.need(n * unit);
    let s = '';
    if (unit === 1) {
      for (let i = 0; i < n; i += 8192) {
        const take = n - i < 8192 ? n - i : 8192;
        const chunk = new Uint8ArrayCtor(this.buf, this.off + this.at + i, take);
        s += reflectApply(fromCharCode, undefined, chunk as unknown as never[]) as string;
      }
    } else {
      for (let i = 0; i < n; i += 8192) {
        const take = n - i < 8192 ? n - i : 8192;
        const base = this.at + 2 * i;
        for (let j = 0; j < take; j++) {
          utf16Chunk[j] = reflectApply(dvGetUint16, this.view, [base + 2 * j, true]) as number;
        }
        const slice = take === 8192 ? utf16Chunk : new Uint16ArrayCtor(utf16ChunkBuf, 0, take);
        s += reflectApply(fromCharCode, undefined, slice as unknown as never[]) as string;
      }
    }
    this.at += n * unit;
    return s;
  }
  readString(maxChars?: number): string {
    const tag = this.u8();
    if (tag !== TAG_LATIN1 && tag !== TAG_UTF16) throw new SubtleCodecMalformed('expected string');
    return this.string(tag, maxChars);
  }
  copyBytes(): Uint8Array {
    const n = this.u32();
    this.binaryBytes += n;
    if (this.binaryBytes > MAX_SUBTLE_BYTES)
      throw new SubtleCodecMalformed('binary payload over bound');
    this.need(n);
    const out = copyU8(this.bytes, this.at, n);
    this.at += n;
    return out;
  }
  done(): void {
    if (this.at !== this.len) throw new SubtleCodecMalformed('trailing bytes');
  }
}

function writeValue(
  w: Writer,
  v: unknown,
  open: object[],
  getKeyId: ((o: object) => number | undefined) | undefined,
  registerKey: ((o: object) => EncodedCryptoKeyMeta | undefined) | undefined,
): void {
  w.countNode();
  switch (typeof v) {
    case 'undefined':
      w.u8(TAG_UNDEFINED);
      return;
    case 'boolean':
      w.u8(v ? TAG_TRUE : TAG_FALSE);
      return;
    case 'number':
      w.u8(TAG_NUMBER);
      w.f64(v);
      return;
    case 'string':
      w.string(v);
      return;
    case 'bigint': {
      const raw = reflectApply(bigIntToString, v, [10]) as string;
      // Every WebCrypto op rejects BigInt regardless of magnitude; clamp huge BigInts to a sentinel.
      w.u8(TAG_BIGINT);
      w.string(raw.length > MAX_BIGINT_WRITE_CHARS ? '0' : raw);
      return;
    }
    case 'symbol':
      w.u8(TAG_SYMBOL);
      return;
    case 'function':
      w.u8(TAG_FUNCTION);
      return;
    case 'object':
      if (v === null) {
        w.u8(TAG_NULL);
        return;
      }
      break;
  }

  const o = v as object;
  if (getKeyId !== undefined) {
    const keyId = getKeyId(o);
    if (keyId !== undefined) {
      w.u8(TAG_KEY_REF);
      w.u32(keyId);
      return;
    }
  }
  if (registerKey !== undefined) {
    const meta = registerKey(o);
    if (meta !== undefined) {
      w.u8(TAG_KEY_META);
      w.u32(meta.id);
      w.string(meta.type);
      w.u8(meta.extractable ? 1 : 0);
      writeValue(w, meta.algorithm, open, undefined, undefined);
      w.u32(meta.usages.length);
      for (let i = 0; i < meta.usages.length; i++) w.string(meta.usages[i] as string);
      return;
    }
  }

  // Binary sources by internal slot (never fooled by guest prototypes).
  if (isSharedArrayBuffer(o)) {
    w.u8(TAG_SAB);
    return;
  }
  if (isArrayBuffer(o)) {
    if (isDetachedAb(o)) {
      w.rawBytes(TAG_ARRAY_BUFFER, new Uint8ArrayCtor(0), 0);
      return;
    }
    const len = reflectApply(abByteLength, o, []) as number;
    w.rawBytes(TAG_ARRAY_BUFFER, new Uint8ArrayCtor(o as ArrayBuffer, 0, len), len);
    return;
  }
  const tag = reflectApply(taTag, o, []) as string | undefined;
  if (tag !== undefined) {
    const buf = reflectApply(taBuffer, o, []) as object;
    if (isSharedArrayBuffer(buf)) {
      w.u8(TAG_SAB_VIEW);
      return;
    }
    const wireTag = tag === 'Uint8Array' ? TAG_UINT8_ARRAY : TAG_DATA_VIEW;
    if (isDetachedAb(buf)) {
      w.rawBytes(wireTag, new Uint8ArrayCtor(0), 0);
      return;
    }
    const off = reflectApply(taByteOffset, o, []) as number;
    const len = reflectApply(taByteLength, o, []) as number;
    w.rawBytes(wireTag, new Uint8ArrayCtor(buf as ArrayBuffer, off, len), len);
    return;
  }
  if (tries(dvBuffer, o)) {
    const buf = reflectApply(dvBuffer, o, []) as object;
    if (isSharedArrayBuffer(buf)) {
      w.u8(TAG_SAB_VIEW);
      return;
    }
    // Let detached/OOB DataView throw V8's exact TypeError (byteLength before byteOffset, matching Node).
    const len = reflectApply(dvByteLength, o, []) as number;
    const off = reflectApply(dvByteOffset, o, []) as number;
    w.rawBytes(TAG_DATA_VIEW, new Uint8ArrayCtor(buf as ArrayBuffer, off, len), len);
    return;
  }

  for (let i = 0; i < open.length; i++) {
    if (open[i] === o) throw new SubtleCodecLimit('Cyclic object in SubtleCrypto value');
  }
  if (open.length >= MAX_SUBTLE_DEPTH) {
    throw new SubtleCodecLimit(`SubtleCrypto value nests deeper than ${MAX_SUBTLE_DEPTH}`);
  }
  defineData(open, open.length, o);
  try {
    if (isArray(o)) {
      const len = (o as unknown[]).length;
      w.u8(TAG_ARRAY);
      w.u32(len);
      for (let i = 0; i < len; i++) {
        writeValue(w, (o as unknown[])[i], open, getKeyId, registerKey);
      }
      return;
    }
    const rawKeys = ownKeys(o);
    const keys: string[] = [];
    for (let i = 0; i < rawKeys.length; i++) {
      const k = rawKeys[i];
      if (typeof k === 'string') defineData(keys, keys.length, k);
    }
    w.u8(TAG_OBJECT);
    w.u32(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i] as string;
      w.string(k);
      writeValue(w, (o as Record<string, unknown>)[k], open, getKeyId, registerKey);
    }
  } finally {
    open.length--;
  }
}

function readValue(
  r: Reader,
  depth: number,
  fastArray: boolean,
  resolveKey: ((id: number) => unknown) | undefined,
  makeKey: ((meta: EncodedCryptoKeyMeta) => unknown) | undefined,
): unknown {
  r.countNode();
  const tag = r.u8();
  switch (tag) {
    case TAG_UNDEFINED:
      return undefined;
    case TAG_NULL:
      return null;
    case TAG_FALSE:
      return false;
    case TAG_TRUE:
      return true;
    case TAG_NUMBER:
      return r.f64();
    case TAG_LATIN1:
    case TAG_UTF16:
      return r.string(tag);
    case TAG_ARRAY_BUFFER: {
      const u8 = r.copyBytes();
      return reflectApply(taBuffer, u8, []) as ArrayBuffer;
    }
    case TAG_UINT8_ARRAY:
      return r.copyBytes();
    case TAG_DATA_VIEW: {
      const u8 = r.copyBytes();
      const ab = reflectApply(taBuffer, u8, []) as ArrayBuffer;
      return new DataViewCtor(ab);
    }
    case TAG_SAB:
      return sabCtor !== undefined ? new sabCtor(0) : {};
    case TAG_SAB_VIEW:
      return sabCtor !== undefined ? new Uint8ArrayCtor(new sabCtor(0)) : {};
    case TAG_KEY_REF: {
      const id = r.u32();
      if (resolveKey === undefined) throw new SubtleCodecMalformed('unexpected key ref');
      return resolveKey(id);
    }
    case TAG_KEY_META: {
      if (makeKey === undefined) throw new SubtleCodecMalformed('unexpected key meta');
      const id = r.u32();
      const type = r.readString();
      const extractable = r.u8() !== 0;
      const algorithm = readValue(r, depth + 1, fastArray, undefined, undefined);
      const usageCount = r.u32();
      r.need(usageCount);
      const usages: string[] = [];
      for (let i = 0; i < usageCount; i++) {
        const u = r.readString();
        if (fastArray) usages[i] = u;
        else defineData(usages, i, u);
      }
      return makeKey({ id, type, extractable, algorithm, usages });
    }
    case TAG_ARRAY: {
      if (depth >= MAX_SUBTLE_DEPTH) throw new SubtleCodecMalformed('nested past bound');
      const n = r.u32();
      r.need(n);
      const out: unknown[] = [];
      for (let i = 0; i < n; i++) {
        const v = readValue(r, depth + 1, fastArray, resolveKey, makeKey);
        if (fastArray) out[i] = v;
        else defineData(out, i, v);
      }
      return out;
    }
    case TAG_OBJECT: {
      if (depth >= MAX_SUBTLE_DEPTH) throw new SubtleCodecMalformed('nested past bound');
      const n = r.u32();
      r.need(n * 2);
      const out: Record<string, unknown> = {};
      for (let i = 0; i < n; i++) {
        const key = r.readString();
        if (hasOwn(out, key)) throw new SubtleCodecMalformed('duplicate key');
        defineData(out, key, readValue(r, depth + 1, fastArray, resolveKey, makeKey));
      }
      return out;
    }
    case TAG_BIGINT: {
      const s = r.readString(MAX_BIGINT_READ_CHARS);
      try {
        return BigIntCtor(s);
      } catch {
        throw new SubtleCodecMalformed('invalid bigint');
      }
    }
    case TAG_SYMBOL:
      return SymbolCtor();
    case TAG_FUNCTION:
      return () => {};
    default:
      throw new SubtleCodecMalformed(`unknown tag ${tag}`);
  }
}

/** Guest -> host: encode an argument list for a `SubtleCrypto` op or `SubtleCrypto.supports`. */
export function encodeSubtleArgs(
  args: readonly unknown[],
  getKeyId: ((o: object) => number | undefined) | undefined,
  maxBytes: number,
): Uint8Array {
  const w = new Writer(maxBytes);
  const open: object[] = [];
  w.u8(TAG_ARRAY);
  w.u32(args.length);
  for (let i = 0; i < args.length; i++) {
    writeValue(w, args[i], open, getKeyId, undefined);
  }
  return w.finish();
}

/** Host side: decode an argument array, resolving `CryptoKey` handles via `resolveKey`. */
export function decodeSubtleArgs(
  bytes: Uint8Array,
  resolveKey: ((id: number) => unknown) | undefined,
  maxBytes: number,
): unknown[] {
  const r = new Reader(bytes, maxBytes);
  if (r.u8() !== TAG_ARRAY) throw new SubtleCodecMalformed('args must be an array');
  const count = r.u32();
  r.need(count);
  const out: unknown[] = [];
  for (let i = 0; i < count; i++) {
    out[i] = readValue(r, 0, true, resolveKey, undefined);
  }
  r.done();
  return out;
}

/** Host -> guest: encode a subtle result, registering any `CryptoKey` via `registerKey`. */
export function encodeSubtleValue(
  value: unknown,
  registerKey: (o: object) => EncodedCryptoKeyMeta | undefined,
  maxBytes = MAX_SUBTLE_BYTES,
): Uint8Array {
  const w = new Writer(maxBytes);
  const open: object[] = [];
  writeValue(w, value, open, undefined, registerKey);
  return w.finish();
}

/** Guest side: decode a subtle result, constructing guest `CryptoKey`s via `makeKey`. */
export function decodeSubtleValue(
  bytes: Uint8Array,
  makeKey: (meta: EncodedCryptoKeyMeta) => unknown,
  maxBytes = MAX_SUBTLE_BYTES,
): unknown {
  const r = new Reader(bytes, maxBytes);
  const value = readValue(r, 0, false, undefined, makeKey);
  r.done();
  return value;
}

function writeErrorRecord(w: Writer, error: unknown, includeCause: boolean): void {
  let kind = ERR_KIND_ERROR;
  let name = 'Error';
  let message = '';
  let code: string | undefined;
  let cause: unknown;

  if (typeof error === 'object' && error !== null) {
    const e = error as {
      name?: unknown;
      message?: unknown;
      code?: unknown;
      cause?: unknown;
      constructor?: { name?: unknown };
    };
    const ctorName = e.constructor?.name;
    if (
      ctorName === 'DOMException' ||
      (typeof DOMException === 'function' && error instanceof DOMException)
    ) {
      kind = ERR_KIND_DOM;
      name = typeof e.name === 'string' ? e.name : 'Error';
    } else if (error instanceof TypeError || ctorName === 'TypeError') {
      kind = ERR_KIND_TYPE;
      name = 'TypeError';
    } else if (error instanceof RangeError || ctorName === 'RangeError') {
      kind = ERR_KIND_RANGE;
      name = 'RangeError';
    } else {
      kind = ERR_KIND_ERROR;
      name = typeof e.name === 'string' ? e.name : 'Error';
    }
    message = typeof e.message === 'string' ? e.message : '';
    if (kind !== ERR_KIND_DOM && typeof e.code === 'string') code = e.code;
    if (includeCause && typeof e.cause === 'object' && e.cause !== null) {
      const c = e.cause as { name?: unknown; message?: unknown };
      if (typeof c.name === 'string' || typeof c.message === 'string') cause = e.cause;
    }
  } else {
    message = String(error);
  }
  if (message.length > MAX_ERROR_MESSAGE_CHARS) {
    message = reflectApply(stringSlice, message, [0, MAX_ERROR_MESSAGE_CHARS]) as string;
  }

  w.u8(TAG_ERROR);
  w.u8(kind);
  w.string(name);
  w.string(message);
  w.u8(code !== undefined ? 1 : 0);
  if (code !== undefined) w.string(code);
  w.u8(cause !== undefined ? 1 : 0);
  if (cause !== undefined) writeErrorRecord(w, cause, false);
}

const ERR_KINDS: readonly SubtleErrorKind[] = ['Error', 'TypeError', 'RangeError', 'DOMException'];

function readErrorRecord(r: Reader, allowCause: boolean): EncodedSubtleError {
  if (r.u8() !== TAG_ERROR) throw new SubtleCodecMalformed('expected error');
  const kind = ERR_KINDS[r.u8()] ?? 'Error';
  const name = r.readString();
  const message = r.readString();
  const code = r.u8() !== 0 ? r.readString() : undefined;
  const hasCause = r.u8() !== 0;
  if (hasCause && !allowCause) throw new SubtleCodecMalformed('nested error cause');
  const cause = hasCause ? readErrorRecord(r, false) : undefined;
  return {
    kind,
    name,
    message,
    ...(code !== undefined ? { code } : {}),
    ...(cause !== undefined ? { cause } : {}),
  };
}

/** Host -> guest: encode a sanitized error (kind, name, message, optional code & 1-level cause; never stack). */
export function encodeSubtleError(error: unknown): Uint8Array {
  const w = new Writer(MAX_ERROR_MESSAGE_CHARS * 4 + 1024);
  writeErrorRecord(w, error, true);
  return w.finish();
}

/** Guest side: decode a sanitized error from host bytes. */
export function decodeSubtleError(bytes: Uint8Array): EncodedSubtleError {
  const r = new Reader(bytes, MAX_ERROR_MESSAGE_CHARS * 4 + 1024);
  const err = readErrorRecord(r, true);
  r.done();
  return err;
}

/** Host -> guest sync result for `SubtleCrypto.supports`. */
export function encodeSupportsResult(ok: boolean, valueOrError: unknown): Uint8Array {
  if (ok) return Uint8ArrayCtor.of(1, valueOrError ? 1 : 0);
  const errBytes = encodeSubtleError(valueOrError);
  const out = new Uint8ArrayCtor(1 + (reflectApply(taByteLength, errBytes, []) as number));
  out[0] = 0;
  reflectApply(uint8Set, out, [errBytes, 1]);
  return out;
}

/** Guest side decode for sync `SubtleCrypto.supports`. */
export function decodeSupportsResult(
  bytes: Uint8Array,
):
  | { readonly ok: true; readonly value: boolean }
  | { readonly ok: false; readonly error: EncodedSubtleError } {
  const len = reflectApply(taByteLength, bytes, []) as number;
  if (len < 2) throw new SubtleCodecMalformed('truncated supports result');
  if (bytes[0] === 1) {
    if (len !== 2) throw new SubtleCodecMalformed('trailing supports bytes');
    return { ok: true, value: bytes[1] !== 0 };
  }
  if (bytes[0] === 0) return { ok: false, error: decodeSubtleError(copyU8(bytes, 1, len - 1)) };
  throw new SubtleCodecMalformed('bad supports flag');
}
