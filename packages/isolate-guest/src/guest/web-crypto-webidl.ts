/**
 * Operation-specific WebIDL dictionary, sequence, BufferSource, and primitive conversion for guest
 * `crypto.subtle` (ADR-0625): runs inside the guest realm before wire encoding so WebCrypto reads
 * ONLY operation-relevant algorithm/JWK members in Node v24.16.0's WebIDL order, defers
 * `BufferSource` copies until after all dictionary getters run, validates data `BufferSource`s and
 * arity synchronously (including during `process.on('exit')`), preserves `BigInt`/`Symbol` for
 * Node's `ERR_INVALID_ARG_TYPE`, and uses load-captured primordials throughout.
 */
import {
  MAX_SUBTLE_BYTES,
  MAX_SUBTLE_DEPTH,
  MAX_SUBTLE_NODES,
  SubtleCodecLimit,
  type SubtleOp,
  isSubtleCodecLimit,
} from '../subtle-codec.ts';

type Fn = (...args: never[]) => unknown;
const { apply: reflectApply } = Reflect;
const { defineProperty, getOwnPropertyDescriptor, getPrototypeOf, hasOwn } = Object;
const TypeErrorOf = TypeError;
const StringOf = String;
const NumberOf = Number;
const BooleanOf = Boolean;
const Uint8ArrayOf = Uint8Array;
const DataViewOf = DataView;
const SetOf = Set;
const SymbolIterator = Symbol.iterator;
const setHas = Set.prototype.has as Fn;
const stringToUpperCase = String.prototype.toUpperCase as Fn;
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
const uint8Set = Uint8Array.prototype.set as Fn;

const JWK_OTH_FIELDS = ['d', 'r', 't'] as const;
const JWK_STR_HEAD = ['alg', 'crv', 'd', 'dp', 'dq', 'e'] as const;
const JWK_STR_TAIL = ['p', 'priv', 'pub', 'q', 'qi', 'use', 'x', 'y'] as const;

const VALID_KEY_USAGES = new SetOf(
  'encrypt,decrypt,sign,verify,deriveKey,deriveBits,wrapKey,unwrapKey,encapsulateBits,encapsulateKey,decapsulateBits,decapsulateKey'.split(
    ',',
  ),
);

const BUFFER_KEY_FORMATS = new SetOf(
  'raw,pkcs8,spki,raw-public,raw-private,raw-secret,raw-seed'.split(','),
);

const ROLE_BY_OP: Readonly<Record<string, AlgRole>> = {
  __proto__: null as unknown as AlgRole,
  digest: 'digest',
  generateKey: 'generateKey',
  importKey: 'importKey',
  encrypt: 'encrypt',
  decrypt: 'encrypt',
  wrapKey: 'encrypt',
  unwrapKey: 'encrypt',
  sign: 'sign',
  verify: 'sign',
  deriveBits: 'deriveBits',
  deriveKey: 'deriveBits',
};

const SUPPORTS_THIRD_ROLE: Readonly<Record<string, AlgRole>> = {
  __proto__: null as unknown as AlgRole,
  deriveKey: 'generateKey',
  wrapKey: 'kem',
  unwrapKey: 'importKey',
  encapsulateKey: 'importKey',
  decapsulateKey: 'importKey',
};

let sabByteLength: Fn | undefined;
export function bindWebIdlSharedArrayBuffer(Ctor: SharedArrayBufferConstructor): void {
  sabByteLength = getOwnPropertyDescriptor(Ctor.prototype, 'byteLength')?.get as Fn | undefined;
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

function missingArgsError(op: string, required: number, present: number): TypeError {
  const err = new TypeErrorOf(
    `Failed to execute '${op}' on 'SubtleCrypto': ${required} argument${required === 1 ? '' : 's'} required, but only ${present} present.`,
  );
  defineData(err, 'code', 'ERR_MISSING_ARGS');
  return err;
}

function invalidArgTypeError(message: string): TypeError {
  const err = new TypeErrorOf(message);
  defineData(err, 'code', 'ERR_INVALID_ARG_TYPE');
  return err;
}

function isObjectLike(v: unknown): v is object {
  return (typeof v === 'object' && v !== null) || typeof v === 'function';
}

function tries(fn: Fn, self: unknown): boolean {
  try {
    reflectApply(fn, self, []);
    return true;
  } catch {
    return false;
  }
}

function isSharedArrayBuffer(v: object): boolean {
  return sabByteLength !== undefined && tries(sabByteLength, v);
}

function isDetachedAb(ab: object): boolean {
  return abDetached !== undefined && (reflectApply(abDetached, ab, []) as boolean);
}

function isBufferSource(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) return false;
  return (
    tries(abByteLength, v) ||
    isSharedArrayBuffer(v) ||
    reflectApply(taTag, v, []) !== undefined ||
    tries(dvBuffer, v)
  );
}

function copyBytes(buf: ArrayBuffer, off: number, len: number): Uint8Array {
  const src = new Uint8ArrayOf(buf, off, len);
  const copy = new Uint8ArrayOf(len);
  if (len > 0) reflectApply(uint8Set, copy, [src]);
  return copy;
}

function checkByteCap(len: number): void {
  if (len > MAX_SUBTLE_BYTES) {
    throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${MAX_SUBTLE_BYTES} bytes`);
  }
}

/** Validate a top-level `BufferSource` synchronously before encoding (also during `process.on('exit')`). */
function validateDataBufferSource(v: unknown, op: string, ordinal: string): unknown {
  const notBuf = (): TypeError =>
    invalidArgTypeError(
      `Failed to execute '${op}' on 'SubtleCrypto': ${ordinal} argument is not instance of ArrayBuffer, Buffer, TypedArray, or DataView.`,
    );
  const sabView = (): TypeError =>
    invalidArgTypeError(
      `Failed to execute '${op}' on 'SubtleCrypto': ${ordinal} argument is a view on a SharedArrayBuffer, which is not allowed.`,
    );
  if (typeof v !== 'object' || v === null || isSharedArrayBuffer(v)) throw notBuf();
  if (tries(abByteLength, v)) {
    if (!isDetachedAb(v)) checkByteCap(reflectApply(abByteLength, v, []) as number);
    return v;
  }
  if (reflectApply(taTag, v, []) !== undefined) {
    const buf = reflectApply(taBuffer, v, []) as object;
    if (isSharedArrayBuffer(buf)) throw sabView();
    if (!isDetachedAb(buf)) checkByteCap(reflectApply(taByteLength, v, []) as number);
    return v;
  }
  if (tries(dvBuffer, v)) {
    const buf = reflectApply(dvBuffer, v, []) as object;
    if (isSharedArrayBuffer(buf)) throw sabView();
    const len = reflectApply(dvByteLength, v, []) as number;
    void reflectApply(dvByteOffset, v, []);
    checkByteCap(len);
    return v;
  }
  throw notBuf();
}

/** Snapshot a dict `BufferSource` AFTER all getters ran; non-BufferSource objects become `{}`. */
function snapshotBufferSource(v: unknown): unknown {
  if (typeof v !== 'object' || v === null || isSharedArrayBuffer(v)) return v;
  if (tries(abByteLength, v)) {
    const len = reflectApply(abByteLength, v, []) as number;
    checkByteCap(len);
    return reflectApply(taBuffer, copyBytes(v as ArrayBuffer, 0, len), []) as ArrayBuffer;
  }
  const tag = reflectApply(taTag, v, []) as string | undefined;
  if (tag !== undefined) {
    const buf = reflectApply(taBuffer, v, []) as object;
    if (isSharedArrayBuffer(buf)) return v;
    const off = reflectApply(taByteOffset, v, []) as number;
    const len = reflectApply(taByteLength, v, []) as number;
    checkByteCap(len);
    const copy = copyBytes(buf as ArrayBuffer, off, len);
    return tag === 'Uint8Array'
      ? copy
      : new DataViewOf(reflectApply(taBuffer, copy, []) as ArrayBuffer);
  }
  if (tries(dvBuffer, v)) {
    const buf = reflectApply(dvBuffer, v, []) as object;
    if (isSharedArrayBuffer(buf)) return v;
    const len = reflectApply(dvByteLength, v, []) as number;
    const off = reflectApply(dvByteOffset, v, []) as number;
    checkByteCap(len);
    const copy = copyBytes(buf as ArrayBuffer, off, len);
    return new DataViewOf(reflectApply(taBuffer, copy, []) as ArrayBuffer);
  }
  return {};
}

/** WebIDL `DOMString` conversion: preserves `Symbol` for Node's `ERR_INVALID_ARG_TYPE`. */
function toDomString(v: unknown): string | symbol {
  if (typeof v === 'symbol') return v;
  return `${v as string}`;
}

/** WebIDL numeric conversion: preserves `BigInt`/`Symbol` for Node's `ERR_INVALID_ARG_TYPE`. */
function toNumber(v: unknown): unknown {
  if (typeof v === 'bigint' || typeof v === 'symbol') return v;
  return NumberOf(v);
}

function readIterable<T>(
  v: unknown,
  label: string,
  mapItem: (item: unknown, idx: number) => T,
): T[] | null {
  if (!isObjectLike(v)) return null;
  const iterFn = (v as Record<symbol, unknown>)[SymbolIterator];
  if (iterFn === undefined || iterFn === null) return null;
  if (typeof iterFn !== 'function') throw new TypeErrorOf('V?.[SymbolIterator] is not a function');
  const iter = reflectApply(iterFn as Fn, v, []) as { next?: Fn } | null | undefined;
  if (!isObjectLike(iter)) return null;
  const out: T[] = [];
  for (;;) {
    const nextFn = iter.next;
    if (nextFn === undefined || nextFn === null) return null;
    if (typeof nextFn !== 'function') throw new TypeErrorOf('iter?.next is not a function');
    const step = reflectApply(nextFn, iter, []) as { done?: unknown; value?: unknown };
    if (step === undefined) return null;
    if (step.done === true) break;
    if (out.length >= MAX_SUBTLE_NODES) {
      throw new SubtleCodecLimit(`${label} exceeds ${MAX_SUBTLE_NODES} entries`);
    }
    defineData(out, out.length, mapItem(step.value, out.length));
  }
  return out;
}

/** WebIDL `sequence<DOMString>` conversion (JWK `key_ops`). */
function convertStringSequence(v: unknown): unknown {
  return isObjectLike(v) ? (readIterable(v, 'sequence', toDomString) ?? {}) : v;
}

/** WebIDL `sequence<KeyUsage>` conversion: validates each enum element per step as in Node. */
function convertKeyUsages(v: unknown, op: string, ordinal: string): unknown {
  if (!isObjectLike(v)) return v;
  return (
    readIterable(v, 'sequence', (item, idx) => {
      const s = typeof item === 'symbol' ? StringOf(item) : `${item as string}`;
      if (!(reflectApply(setHas, VALID_KEY_USAGES, [s]) as boolean)) {
        const err = new TypeErrorOf(
          `Failed to execute '${op}' on 'SubtleCrypto': ${ordinal} argument[${idx}] value '${s}' is not a valid enum value of type KeyUsage.`,
        );
        defineData(err, 'code', 'ERR_INVALID_ARG_VALUE');
        throw err;
      }
      return s;
    }) ?? {}
  );
}

/** Pass genuine guest `CryptoKey` untouched (codec emits key ref); non-keys become `{}` for Node's ERR_INVALID_ARG_TYPE. */
function passKey(v: unknown, getKeyId: (o: object) => number | undefined): unknown {
  return isObjectLike(v) && getKeyId(v) !== undefined ? v : isObjectLike(v) ? {} : v;
}

function rejectSymbolAlg(v: unknown, op: string): void {
  if (typeof v === 'symbol') {
    throw invalidArgTypeError(
      `Failed to execute '${op}' on 'SubtleCrypto': 1st argument is a Symbol and cannot be converted to a string.`,
    );
  }
}

function convertDeriveBitsLength(v: unknown, op: string): unknown {
  if (v === undefined || v === null) return v;
  if (typeof v === 'bigint' || typeof v === 'symbol') {
    const kind = typeof v === 'bigint' ? 'BigInt' : 'Symbol';
    throw invalidArgTypeError(
      `Failed to execute '${op}' on 'SubtleCrypto': 3rd argument is a ${kind} and cannot be converted to a number.`,
    );
  }
  return NumberOf(v);
}

/** Validate a required top-level `CryptoKey` argument synchronously before data/algorithm conversion. */
function assertKey(
  v: unknown,
  getKeyId: (o: object) => number | undefined,
  op: string,
  ordinal: string,
): unknown {
  if (isObjectLike(v) && getKeyId(v) !== undefined) return v;
  throw invalidArgTypeError(
    `Failed to execute '${op}' on 'SubtleCrypto': ${ordinal} argument is not of type CryptoKey.`,
  );
}

interface PendingBuffer {
  readonly target: Record<string, unknown>;
  readonly key: string;
  readonly raw: unknown;
}

type AlgRole = 'digest' | 'generateKey' | 'importKey' | 'encrypt' | 'sign' | 'deriveBits' | 'kem';

function roleForOp(op: string): AlgRole {
  return hasOwn(ROLE_BY_OP, op) ? (ROLE_BY_OP[op] as AlgRole) : 'kem';
}

/**
 * Convert an `AlgorithmIdentifier` (`object` or `DOMString`) for a specific WebCrypto operation
 * role following Node v24.16.0's `kAlgorithmDefinitions`:
 * - Reads inherited `name` first, then only role-relevant members in lexicographical order.
 * - Normalizes nested `hash` AFTER outer dictionary members (Node step 10).
 * - Snapshots `BufferSource` members AFTER all dictionary getters have run.
 */
function convertAlgorithmInner(
  v: unknown,
  role: AlgRole,
  getKeyId: (o: object) => number | undefined,
  pendingBuffers: PendingBuffer[],
  depth: number,
): unknown {
  if (typeof v === 'string' || typeof v === 'symbol') return v;
  if (!isObjectLike(v)) return toDomString(v);
  if (depth >= MAX_SUBTLE_DEPTH) {
    throw new SubtleCodecLimit(`SubtleCrypto value nests deeper than ${MAX_SUBTLE_DEPTH}`);
  }
  const obj = v as Record<string, unknown>;
  const rawName = obj.name;
  if (rawName === undefined) return {};
  const name = toDomString(rawName);
  const out: Record<string, unknown> = {};
  defineData(out, 'name', name);
  if (typeof name !== 'string') return out;

  const upper = reflectApply(stringToUpperCase, name, []) as string;
  let hasHash = false;
  let rawHash: unknown;

  const readNum = (k: string): void => {
    const val = obj[k];
    if (val !== undefined) defineData(out, k, toNumber(val));
  };
  const readStr = (k: string): void => {
    const val = obj[k];
    if (val !== undefined) defineData(out, k, toDomString(val));
  };
  const readBuf = (k: string): void => {
    const val = obj[k];
    if (val !== undefined) {
      defineData(pendingBuffers, pendingBuffers.length, { target: out, key: k, raw: val });
    }
  };
  const readHashRef = (validateName = false): void => {
    const val = obj.hash;
    if (val !== undefined) {
      hasHash = true;
      rawHash = val;
      if (validateName && isObjectLike(val)) {
        // Mirror Node's Hmac*Params initial `AlgorithmIdentifier` conversion before reading `length`.
        const hName = (val as Record<string, unknown>).name;
        if (hName !== undefined) toDomString(hName);
      }
    }
  };

  if (role === 'digest') {
    if (upper === 'CSHAKE128' || upper === 'CSHAKE256') {
      readBuf('customization');
      readBuf('functionName');
      readNum('outputLength');
    }
  } else if (role === 'generateKey') {
    switch (upper) {
      case 'HMAC':
        readHashRef(true);
        readNum('length');
        break;
      case 'KMAC128':
      case 'KMAC256':
      case 'AES-GCM':
      case 'AES-CBC':
      case 'AES-CTR':
      case 'AES-KW':
      case 'AES-OCB':
        readNum('length');
        break;
      case 'RSASSA-PKCS1-V1_5':
      case 'RSA-PSS':
      case 'RSA-OAEP':
        readHashRef();
        readNum('modulusLength');
        readBuf('publicExponent');
        break;
      case 'ECDSA':
      case 'ECDH':
        readStr('namedCurve');
        break;
    }
  } else if (role === 'importKey') {
    switch (upper) {
      case 'HMAC':
        readHashRef(true);
        readNum('length');
        break;
      case 'KMAC128':
      case 'KMAC256':
        readNum('length');
        break;
      case 'RSASSA-PKCS1-V1_5':
      case 'RSA-PSS':
      case 'RSA-OAEP':
        readHashRef();
        break;
      case 'ECDSA':
      case 'ECDH':
        readStr('namedCurve');
        break;
    }
  } else if (role === 'encrypt') {
    switch (upper) {
      case 'AES-GCM':
      case 'AES-OCB':
      case 'CHACHA20-POLY1305':
        readBuf('additionalData');
        readBuf('iv');
        readNum('tagLength');
        break;
      case 'AES-CBC':
        readBuf('iv');
        break;
      case 'AES-CTR':
        readBuf('counter');
        readNum('length');
        break;
      case 'RSA-OAEP':
        readBuf('label');
        break;
    }
  } else if (role === 'sign') {
    switch (upper) {
      case 'RSA-PSS':
        readNum('saltLength');
        break;
      case 'ECDSA':
        readHashRef();
        break;
      case 'KMAC128':
      case 'KMAC256':
        readBuf('customization');
        readNum('outputLength');
        break;
      case 'ED448':
      case 'ML-DSA-44':
      case 'ML-DSA-65':
      case 'ML-DSA-87':
        readBuf('context');
        break;
    }
  } else if (role === 'deriveBits') {
    switch (upper) {
      case 'ECDH':
      case 'X25519':
      case 'X448': {
        const pub = obj.public;
        if (pub !== undefined) defineData(out, 'public', passKey(pub, getKeyId));
        break;
      }
      case 'PBKDF2':
        readHashRef();
        readNum('iterations');
        readBuf('salt');
        break;
      case 'HKDF':
        readHashRef();
        readBuf('info');
        readBuf('salt');
        break;
      case 'ARGON2D':
      case 'ARGON2I':
      case 'ARGON2ID':
        readBuf('associatedData');
        readNum('memory');
        readBuf('nonce');
        readNum('parallelism');
        readNum('passes');
        readBuf('secretValue');
        readNum('version');
        break;
    }
  }

  // Node step 10: normalize nested `hash` AFTER outer dictionary fields were read.
  if (hasHash) {
    defineData(
      out,
      'hash',
      convertAlgorithmInner(rawHash, 'digest', getKeyId, pendingBuffers, depth + 1),
    );
  }
  return out;
}

function convertAlgorithm(
  v: unknown,
  role: AlgRole,
  getKeyId: (o: object) => number | undefined,
): unknown {
  const pendingBuffers: PendingBuffer[] = [];
  const out = convertAlgorithmInner(v, role, getKeyId, pendingBuffers, 0);
  // Copy all collected BufferSource fields AFTER every dictionary getter has executed.
  for (let i = 0; i < pendingBuffers.length; i++) {
    const entry = pendingBuffers[i] as PendingBuffer;
    defineData(entry.target, entry.key, snapshotBufferSource(entry.raw));
  }
  return out;
}

/** WebIDL `JsonWebKey` conversion in Node's strict alphabetical member order. */
function convertJwk(v: unknown): unknown {
  if (!isObjectLike(v)) return v;
  const obj = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const readStr = (field: string): void => {
    const val = obj[field];
    if (val !== undefined) defineData(out, field, toDomString(val));
  };
  // Strict alphabetical order: alg, crv, d, dp, dq, e, ext, k, key_ops, kty, n, oth, p, priv, pub, q, qi, use, x, y
  for (let i = 0; i < JWK_STR_HEAD.length; i++) readStr(JWK_STR_HEAD[i] as string);
  const ext = obj.ext;
  if (ext !== undefined) defineData(out, 'ext', BooleanOf(ext));
  readStr('k');
  const keyOps = obj.key_ops;
  if (keyOps !== undefined) defineData(out, 'key_ops', convertStringSequence(keyOps));
  readStr('kty');
  readStr('n');
  const oth = obj.oth;
  if (oth !== undefined) {
    const primes = readIterable(oth, 'JWK oth', (item) => {
      if (!isObjectLike(item)) return item;
      const pObj = item as Record<string, unknown>;
      const pOut: Record<string, unknown> = {};
      for (let j = 0; j < JWK_OTH_FIELDS.length; j++) {
        const f = JWK_OTH_FIELDS[j] as string;
        const val = pObj[f];
        if (val !== undefined) defineData(pOut, f, toDomString(val));
      }
      return pOut;
    });
    defineData(out, 'oth', primes ?? (isObjectLike(oth) ? {} : oth));
  }
  for (let i = 0; i < JWK_STR_TAIL.length; i++) readStr(JWK_STR_TAIL[i] as string);
  return out;
}

/** Required WebIDL argument counts per `SubtleCrypto` async method. */
export const OP_ARITY: Readonly<Record<SubtleOp, number>> = {
  encrypt: 3,
  decrypt: 3,
  sign: 3,
  verify: 4,
  digest: 2,
  generateKey: 3,
  deriveKey: 5,
  deriveBits: 2,
  importKey: 5,
  exportKey: 2,
  wrapKey: 4,
  unwrapKey: 7,
  getPublicKey: 2,
  encapsulateBits: 2,
  encapsulateKey: 5,
  decapsulateBits: 3,
  decapsulateKey: 6,
};

/** Validate arity and convert arguments for a `SubtleCrypto` async op inside the guest realm. */
export function prepareSubtleArgs(
  op: SubtleOp,
  args: readonly unknown[],
  getKeyId: (o: object) => number | undefined,
): unknown[] {
  const minArgs = OP_ARITY[op];
  if (args.length < minArgs) throw missingArgsError(op, minArgs, args.length);
  const out: unknown[] = [];
  const fill = (...vals: unknown[]): void => {
    for (let i = 0; i < vals.length; i++) defineData(out, i, vals[i]);
  };
  const isBufferKeyFmt = (fmt: unknown): boolean =>
    typeof fmt === 'string' && (reflectApply(setHas, BUFFER_KEY_FORMATS, [fmt]) as boolean);
  const isValidKeyFmt = (fmt: unknown): boolean => fmt === 'jwk' || isBufferKeyFmt(fmt);

  switch (op) {
    case 'digest': {
      const data = validateDataBufferSource(args[1], 'digest', '2nd');
      fill(convertAlgorithm(args[0], 'digest', getKeyId), data);
      break;
    }
    case 'encrypt':
    case 'decrypt':
    case 'sign': {
      rejectSymbolAlg(args[0], op);
      const key = assertKey(args[1], getKeyId, op, '2nd');
      const data = validateDataBufferSource(args[2], op, '3rd');
      fill(convertAlgorithm(args[0], op === 'sign' ? 'sign' : 'encrypt', getKeyId), key, data);
      break;
    }
    case 'verify': {
      rejectSymbolAlg(args[0], 'verify');
      const key = assertKey(args[1], getKeyId, 'verify', '2nd');
      const sig = validateDataBufferSource(args[2], 'verify', '3rd');
      const data = validateDataBufferSource(args[3], 'verify', '4th');
      fill(convertAlgorithm(args[0], 'sign', getKeyId), key, sig, data);
      break;
    }
    case 'generateKey': {
      const extractable = BooleanOf(args[1]);
      const usages = convertKeyUsages(args[2], 'generateKey', '3rd');
      fill(convertAlgorithm(args[0], 'generateKey', getKeyId), extractable, usages);
      break;
    }
    case 'deriveBits': {
      rejectSymbolAlg(args[0], 'deriveBits');
      const key = assertKey(args[1], getKeyId, 'deriveBits', '2nd');
      const hasLen = args.length >= 3;
      const len = hasLen ? convertDeriveBitsLength(args[2], 'deriveBits') : undefined;
      const alg = convertAlgorithm(args[0], 'deriveBits', getKeyId);
      if (hasLen) fill(alg, key, len);
      else fill(alg, key);
      break;
    }
    case 'deriveKey': {
      rejectSymbolAlg(args[0], 'deriveKey');
      const key = assertKey(args[1], getKeyId, 'deriveKey', '2nd');
      const extractable = BooleanOf(args[3]);
      const usages = convertKeyUsages(args[4], 'deriveKey', '5th');
      const alg1 = convertAlgorithm(args[0], 'deriveBits', getKeyId);
      const alg2 = convertAlgorithm(args[2], 'generateKey', getKeyId);
      fill(alg1, key, alg2, extractable, usages);
      break;
    }
    case 'importKey': {
      const fmt = toDomString(args[0]);
      const keyData =
        fmt === 'jwk'
          ? convertJwk(args[1])
          : isBufferKeyFmt(fmt)
            ? validateDataBufferSource(args[1], 'importKey', '2nd')
            : isObjectLike(args[1]) && !isBufferSource(args[1])
              ? {}
              : args[1];
      const extractable = BooleanOf(args[3]);
      const usages = convertKeyUsages(args[4], 'importKey', '5th');
      fill(fmt, keyData, convertAlgorithm(args[2], 'importKey', getKeyId), extractable, usages);
      break;
    }
    case 'exportKey': {
      const fmt = toDomString(args[0]);
      const key = isValidKeyFmt(fmt)
        ? assertKey(args[1], getKeyId, 'exportKey', '2nd')
        : passKey(args[1], getKeyId);
      fill(fmt, key);
      break;
    }
    case 'wrapKey': {
      const fmt = toDomString(args[0]);
      const validFmt = isValidKeyFmt(fmt);
      const key = validFmt
        ? assertKey(args[1], getKeyId, 'wrapKey', '2nd')
        : passKey(args[1], getKeyId);
      const wrapKey = validFmt
        ? assertKey(args[2], getKeyId, 'wrapKey', '3rd')
        : passKey(args[2], getKeyId);
      fill(fmt, key, wrapKey, convertAlgorithm(args[3], 'encrypt', getKeyId));
      break;
    }
    case 'unwrapKey': {
      const fmt = toDomString(args[0]);
      const validFmt = isValidKeyFmt(fmt);
      const wrapped = validFmt
        ? validateDataBufferSource(args[1], 'unwrapKey', '2nd')
        : isObjectLike(args[1]) && !isBufferSource(args[1])
          ? {}
          : args[1];
      const unwrapKey = validFmt
        ? assertKey(args[2], getKeyId, 'unwrapKey', '3rd')
        : passKey(args[2], getKeyId);
      const extractable = BooleanOf(args[5]);
      const usages = convertKeyUsages(args[6], 'unwrapKey', '7th');
      const wrapAlg = convertAlgorithm(args[3], 'encrypt', getKeyId);
      const unwrappedAlg = convertAlgorithm(args[4], 'importKey', getKeyId);
      fill(fmt, wrapped, unwrapKey, wrapAlg, unwrappedAlg, extractable, usages);
      break;
    }
    case 'getPublicKey':
      fill(
        assertKey(args[0], getKeyId, 'getPublicKey', '1st'),
        convertKeyUsages(args[1], 'getPublicKey', '2nd'),
      );
      break;
    case 'encapsulateBits': {
      rejectSymbolAlg(args[0], 'encapsulateBits');
      const key = assertKey(args[1], getKeyId, 'encapsulateBits', '2nd');
      fill(convertAlgorithm(args[0], 'kem', getKeyId), key);
      break;
    }
    case 'encapsulateKey': {
      rejectSymbolAlg(args[0], 'encapsulateKey');
      const key = assertKey(args[1], getKeyId, 'encapsulateKey', '2nd');
      const extractable = BooleanOf(args[3]);
      const usages = convertKeyUsages(args[4], 'encapsulateKey', '5th');
      const alg1 = convertAlgorithm(args[0], 'kem', getKeyId);
      const alg2 = convertAlgorithm(args[2], 'importKey', getKeyId);
      fill(alg1, key, alg2, extractable, usages);
      break;
    }
    case 'decapsulateBits': {
      rejectSymbolAlg(args[0], 'decapsulateBits');
      const key = assertKey(args[1], getKeyId, 'decapsulateBits', '2nd');
      const ct = validateDataBufferSource(args[2], 'decapsulateBits', '3rd');
      fill(convertAlgorithm(args[0], 'kem', getKeyId), key, ct);
      break;
    }
    case 'decapsulateKey': {
      rejectSymbolAlg(args[0], 'decapsulateKey');
      const key = assertKey(args[1], getKeyId, 'decapsulateKey', '2nd');
      const ct = validateDataBufferSource(args[2], 'decapsulateKey', '3rd');
      const extractable = BooleanOf(args[4]);
      const usages = convertKeyUsages(args[5], 'decapsulateKey', '6th');
      const alg1 = convertAlgorithm(args[0], 'kem', getKeyId);
      const alg2 = convertAlgorithm(args[3], 'importKey', getKeyId);
      fill(alg1, key, ct, alg2, extractable, usages);
      break;
    }
  }
  return out;
}

/**
 * Validate arity and convert arguments for synchronous `SubtleCrypto.supports`.
 * Returns `null` when algorithm conversion throws (Node's `SubtleCrypto.supports` returns `false`).
 */
export function prepareSupportsArgs(
  args: readonly unknown[],
  getKeyId: (o: object) => number | undefined,
): unknown[] | null {
  if (args.length < 2) throw missingArgsError('supports', 2, args.length);
  const op = toDomString(args[0]);
  const out: unknown[] = [];
  defineData(out, 0, op);
  if (typeof op !== 'string') {
    defineData(out, 1, {});
    return out;
  }
  const hasThird = args.length >= 3 && args[2] !== undefined;
  let thirdVal: unknown;
  let hasThirdOut = false;
  if (hasThird && op === 'deriveBits') {
    thirdVal = convertDeriveBitsLength(args[2], 'supports');
    hasThirdOut = true;
  }
  try {
    // Node normalizes additionalAlgorithm (3rd arg) BEFORE primary algorithm (2nd arg).
    if (hasThird && hasOwn(SUPPORTS_THIRD_ROLE, op)) {
      thirdVal = convertAlgorithm(args[2], SUPPORTS_THIRD_ROLE[op] as AlgRole, getKeyId);
      hasThirdOut = true;
    }
    defineData(out, 1, convertAlgorithm(args[1], roleForOp(op), getKeyId));
    if (hasThirdOut) defineData(out, 2, thirdVal);
  } catch (err) {
    if (isSubtleCodecLimit(err)) throw err;
    return null;
  }
  return out;
}
