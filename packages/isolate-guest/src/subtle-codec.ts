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

/** Max concurrent in-flight `crypto.subtle` ops per isolate call. */
export const MAX_SUBTLE_IN_FLIGHT = 64;
/** Max encoded request size, total in-flight bytes, and `deriveBits` output bytes per call. */
export const MAX_SUBTLE_BYTES = 32 * 2 ** 20;
/** Max live `CryptoKey` handles held on the host per isolate call. */
export const MAX_SUBTLE_KEYS = 4096;
/** Max object/array nesting depth in subtle arguments or results. */
export const MAX_SUBTLE_DEPTH = 32;
/** Max encoded argument bytes for synchronous `SubtleCrypto.supports`. */
export const MAX_SUBTLE_SUPPORTS_BYTES = 64 * 1024;
/** Max characters of a sanitized error message crossing host -> guest. */
const MAX_ERROR_MESSAGE_CHARS = 4096;
/** Max elements materialized from a non-Array `keyUsages` iterable. */
const MAX_ITERABLE_ITEMS = 1024;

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
}

/** Malformed wire bytes: what an honest encoder never emits. */
export class SubtleCodecMalformed extends Error {}

/** Bound exceeded while encoding/decoding (payload size, nesting depth, cycle). */
export class SubtleCodecLimit extends RangeError {
  readonly code = 'ERR_ISOLATE_HOST_SUBTLE_LIMIT';
}

// Primordials captured at module load.
type Fn = (...args: never[]) => unknown;
const { apply: reflectApply, ownKeys } = Reflect;
const {
  getPrototypeOf,
  getOwnPropertyDescriptor,
  hasOwn,
  defineProperty,
  prototype: ObjectPrototype,
} = Object;
const { isArray } = Array;
const { fromCharCode } = String;
const charCodeAt = String.prototype.charCodeAt as Fn;
const stringSlice = String.prototype.slice as Fn;
const bigIntToString = BigInt.prototype.toString as Fn;
const BigIntCtor = BigInt;
const Uint8ArrayCtor = Uint8Array;
const DataViewCtor = DataView;
const SymbolCtor = Symbol;
const SymbolIterator = Symbol.iterator;
const uint8Slice = Uint8Array.prototype.slice as Fn;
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
let sabCtor: SharedArrayBufferConstructor | undefined;
let sabByteLength: Fn | undefined;

/** Bind `SharedArrayBuffer` only when the realm permits it (ADR-0558 `allowSharedArrayBuffer`). */
export function bindSubtleSharedArrayBuffer(Ctor: SharedArrayBufferConstructor): void {
  sabCtor = Ctor;
  sabByteLength = getOwnPropertyDescriptor(Ctor.prototype, 'byteLength')?.get as Fn | undefined;
}
const float64Buf = new Float64Array(1);
const float64Bytes = new Uint8Array(float64Buf.buffer);
const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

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
  readonly maxBytes: number;
  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
    this.bytes = new Uint8ArrayCtor(256);
  }
  room(n: number): void {
    if (n < 0 || this.at + n > this.maxBytes) {
      throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${this.maxBytes} bytes`);
    }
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
    if (this.at + 5 + len > this.maxBytes) {
      throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${this.maxBytes} bytes`);
    }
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
    if (this.at + 5 + byteLen > this.maxBytes) {
      throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${this.maxBytes} bytes`);
    }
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
    return reflectApply(uint8Slice, this.bytes, [0, this.at]) as Uint8Array;
  }
}

class Reader {
  readonly view: DataView;
  readonly bytes: Uint8Array;
  readonly len: number;
  at = 0;
  constructor(bytes: Uint8Array, maxBytes: number) {
    const len = reflectApply(taByteLength, bytes, []) as number;
    if (len > maxBytes) throw new SubtleCodecMalformed('payload over bound');
    const buf = reflectApply(taBuffer, bytes, []) as ArrayBuffer;
    const off = reflectApply(taByteOffset, bytes, []) as number;
    this.bytes = bytes;
    this.len = len;
    this.view = new DataViewCtor(buf, off, len);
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
    const v = this.view.getUint32(this.at, true);
    this.at += 4;
    return v;
  }
  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.at, true);
    this.at += 8;
    return v;
  }
  string(tag: number): string {
    const n = this.u32();
    const unit = tag === TAG_UTF16 ? 2 : 1;
    this.need(n * unit);
    let s = '';
    const codes: number[] = [];
    for (let i = 0; i < n; i++) {
      codes[codes.length] =
        unit === 2
          ? this.view.getUint16(this.at + 2 * i, true)
          : (this.bytes[this.at + i] as number);
      if (codes.length === 8192 || i === n - 1) {
        s += reflectApply(fromCharCode, undefined, codes) as string;
        codes.length = 0;
      }
    }
    this.at += n * unit;
    return s;
  }
  readString(): string {
    const tag = this.u8();
    if (tag !== TAG_LATIN1 && tag !== TAG_UTF16) throw new SubtleCodecMalformed('expected string');
    return this.string(tag);
  }
  copyBytes(): Uint8Array {
    const n = this.u32();
    this.need(n);
    const out = new Uint8ArrayCtor(n);
    if (n > 0) {
      const slice = reflectApply(uint8Slice, this.bytes, [this.at, this.at + n]) as Uint8Array;
      reflectApply(uint8Set, out, [slice]);
    }
    this.at += n;
    return out;
  }
  done(): void {
    if (this.at !== this.len) throw new SubtleCodecMalformed('trailing bytes');
  }
}

/** Collect string property keys of `o` (own string keys + enumerable inherited keys up to Object.prototype). */
function collectObjectKeys(o: object): string[] {
  const keys: string[] = [];
  const seen: Record<string, 1> = { __proto__: null } as unknown as Record<string, 1>;
  const first = ownKeys(o);
  for (let i = 0; i < first.length; i++) {
    const k = first[i];
    if (typeof k === 'string' && !(k in seen)) {
      seen[k] = 1;
      keys[keys.length] = k;
    }
  }
  for (
    let cur = getPrototypeOf(o);
    cur !== null && cur !== ObjectPrototype;
    cur = getPrototypeOf(cur)
  ) {
    const pKeys = ownKeys(cur);
    for (let i = 0; i < pKeys.length; i++) {
      const k = pKeys[i];
      if (typeof k !== 'string' || k in seen) continue;
      const d = getOwnPropertyDescriptor(cur, k);
      if (d?.enumerable) {
        seen[k] = 1;
        keys[keys.length] = k;
      }
    }
  }
  return keys;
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

/** Materialize a non-Array iterable (e.g. `Set(['sign'])`) for a WebIDL `sequence<KeyUsage>` arg. */
function maybeMaterializeIterable(v: unknown): unknown {
  if (typeof v !== 'object' || v === null || isArray(v)) return v;
  // Do not treat BufferSource as a sequence<KeyUsage>.
  if (
    isArrayBuffer(v) ||
    isSharedArrayBuffer(v) ||
    reflectApply(taTag, v, []) !== undefined ||
    tries(dvBuffer, v)
  )
    return v;
  const iterFn = (v as Record<symbol, unknown>)[SymbolIterator];
  if (typeof iterFn !== 'function') return v;
  const iter = reflectApply(iterFn as Fn, v, []) as { next(): { done?: boolean; value?: unknown } };
  if (typeof iter !== 'object' || iter === null) return v;
  const out: unknown[] = [];
  for (;;) {
    const step = reflectApply(iter.next as Fn, iter, []) as { done?: boolean; value?: unknown };
    if (step.done) break;
    if (out.length >= MAX_ITERABLE_ITEMS) {
      throw new SubtleCodecLimit(`keyUsages iterable exceeds ${MAX_ITERABLE_ITEMS} entries`);
    }
    defineData(out, out.length, step.value);
  }
  return out;
}

function writeValue(
  w: Writer,
  v: unknown,
  open: object[],
  getKeyId: ((o: object) => number | undefined) | undefined,
  registerKey: ((o: object) => EncodedCryptoKeyMeta | undefined) | undefined,
): void {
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
      const s = reflectApply(bigIntToString, v, [10]) as string;
      w.u8(TAG_BIGINT);
      w.string(s);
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
    if (isDetachedAb(buf)) {
      w.rawBytes(TAG_DATA_VIEW, new Uint8ArrayCtor(0), 0);
      return;
    }
    const off = reflectApply(dvByteOffset, o, []) as number;
    const len = reflectApply(dvByteLength, o, []) as number;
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
    const keys = collectObjectKeys(o);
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
  resolveKey: ((id: number) => unknown) | undefined,
  makeKey: ((meta: EncodedCryptoKeyMeta) => unknown) | undefined,
): unknown {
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
      const algorithm = readValue(r, depth + 1, undefined, undefined);
      const usageCount = r.u32();
      r.need(usageCount);
      const usages: string[] = [];
      for (let i = 0; i < usageCount; i++) defineData(usages, i, r.readString());
      return makeKey({ id, type, extractable, algorithm, usages });
    }
    case TAG_ARRAY: {
      if (depth >= MAX_SUBTLE_DEPTH) throw new SubtleCodecMalformed('nested past bound');
      const n = r.u32();
      r.need(n);
      const out: unknown[] = [];
      for (let i = 0; i < n; i++) defineData(out, i, readValue(r, depth + 1, resolveKey, makeKey));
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
        defineData(out, key, readValue(r, depth + 1, resolveKey, makeKey));
      }
      return out;
    }
    case TAG_BIGINT: {
      const s = r.readString();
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
  keyUsageArgIndex?: number,
): Uint8Array {
  const w = new Writer(maxBytes);
  const open: object[] = [];
  w.u8(TAG_ARRAY);
  w.u32(args.length);
  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    const item = keyUsageArgIndex === i ? maybeMaterializeIterable(raw) : raw;
    writeValue(w, item, open, getKeyId, undefined);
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
  const decoded = readValue(r, 0, resolveKey, undefined);
  r.done();
  if (!isArray(decoded)) throw new SubtleCodecMalformed('args must be an array');
  return decoded;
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
  const value = readValue(r, 0, undefined, makeKey);
  r.done();
  return value;
}

/** Host -> guest: encode a sanitized error (kind, name, message, optional code; never stack). */
export function encodeSubtleError(error: unknown): Uint8Array {
  let kind = ERR_KIND_ERROR;
  let name = 'Error';
  let message = '';
  let code: string | undefined;

  if (typeof error === 'object' && error !== null) {
    const e = error as {
      name?: unknown;
      message?: unknown;
      code?: unknown;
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
  } else {
    message = String(error);
  }
  if (message.length > MAX_ERROR_MESSAGE_CHARS) {
    message = reflectApply(stringSlice, message, [0, MAX_ERROR_MESSAGE_CHARS]) as string;
  }

  const w = new Writer(MAX_ERROR_MESSAGE_CHARS * 2 + 512);
  w.u8(TAG_ERROR);
  w.u8(kind);
  w.string(name);
  w.string(message);
  w.u8(code !== undefined ? 1 : 0);
  if (code !== undefined) w.string(code);
  return w.finish();
}

/** Guest side: decode a sanitized error from host bytes. */
export function decodeSubtleError(bytes: Uint8Array): EncodedSubtleError {
  const r = new Reader(bytes, MAX_ERROR_MESSAGE_CHARS * 2 + 512);
  if (r.u8() !== TAG_ERROR) throw new SubtleCodecMalformed('expected error');
  const k = r.u8();
  const kind: SubtleErrorKind =
    k === ERR_KIND_DOM
      ? 'DOMException'
      : k === ERR_KIND_TYPE
        ? 'TypeError'
        : k === ERR_KIND_RANGE
          ? 'RangeError'
          : 'Error';
  const name = r.readString();
  const message = r.readString();
  const hasCode = r.u8() !== 0;
  const code = hasCode ? r.readString() : undefined;
  r.done();
  return code !== undefined ? { kind, name, message, code } : { kind, name, message };
}

/** Host -> guest sync result for `SubtleCrypto.supports`. */
export function encodeSupportsResult(ok: boolean, valueOrError: unknown): Uint8Array {
  if (ok) {
    const w = new Writer(8);
    w.u8(1);
    w.u8(valueOrError ? 1 : 0);
    return w.finish();
  }
  const errBytes = encodeSubtleError(valueOrError);
  const errLen = reflectApply(taByteLength, errBytes, []) as number;
  const out = new Uint8ArrayCtor(1 + errLen);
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
  if (bytes[0] === 0) {
    const errSlice = reflectApply(uint8Slice, bytes, [1, len]) as Uint8Array;
    return { ok: false, error: decodeSubtleError(errSlice) };
  }
  throw new SubtleCodecMalformed('bad supports flag');
}
