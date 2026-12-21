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
} from '../subtle-codec.ts';

type Fn = (...args: never[]) => unknown;
const { apply: reflectApply } = Reflect;
const { defineProperty, getOwnPropertyDescriptor, getPrototypeOf, hasOwn } = Object;
const TypeErrorOf = TypeError;
const NumberOf = Number;
const BooleanOf = Boolean;
const ArrayBufferOf = ArrayBuffer;
const Uint8ArrayOf = Uint8Array;
const DataViewOf = DataView;
const SymbolIterator = Symbol.iterator;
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

const BUFFER_KEY_FORMATS: Readonly<Record<string, 1>> = {
  __proto__: null,
  raw: 1,
  pkcs8: 1,
  spki: 1,
  'raw-public': 1,
  'raw-secret': 1,
  'raw-seed': 1,
} as unknown as Readonly<Record<string, 1>>;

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

/**
 * Validate a top-level `BufferSource` argument (e.g. `digest` data, `encrypt` plaintext,
 * `importKey` raw keyData) synchronously so invalid / SAB / cyclic / oversized args reject
 * with Node's exact `TypeError [ERR_INVALID_ARG_TYPE]` or `SubtleCodecLimit` before encoding
 * (and during `process.on('exit')`).
 */
function validateDataBufferSource(v: unknown, op: string, ordinal: string): unknown {
  const notBuf = (): TypeError =>
    invalidArgTypeError(
      `Failed to execute '${op}' on 'SubtleCrypto': ${ordinal} argument is not instance of ArrayBuffer, Buffer, TypedArray, or DataView.`,
    );
  const sabView = (): TypeError =>
    invalidArgTypeError(
      `Failed to execute '${op}' on 'SubtleCrypto': ${ordinal} argument is a view on a SharedArrayBuffer, which is not allowed.`,
    );
  const checkLen = (len: number): void => {
    if (len > MAX_SUBTLE_BYTES) {
      throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${MAX_SUBTLE_BYTES} bytes`);
    }
  };
  if (typeof v !== 'object' || v === null || isSharedArrayBuffer(v)) throw notBuf();
  if (tries(abByteLength, v)) {
    if (!isDetachedAb(v)) checkLen(reflectApply(abByteLength, v, []) as number);
    return v;
  }
  if (reflectApply(taTag, v, []) !== undefined) {
    const buf = reflectApply(taBuffer, v, []) as object;
    if (isSharedArrayBuffer(buf)) throw sabView();
    if (!isDetachedAb(buf)) checkLen(reflectApply(taByteLength, v, []) as number);
    return v;
  }
  if (tries(dvBuffer, v)) {
    const buf = reflectApply(dvBuffer, v, []) as object;
    if (isSharedArrayBuffer(buf)) throw sabView();
    // Detached/OOB DataView throws V8's TypeError (byteLength before byteOffset, matching Node).
    const len = reflectApply(dvByteLength, v, []) as number;
    void reflectApply(dvByteOffset, v, []);
    checkLen(len);
    return v;
  }
  throw notBuf();
}

/**
 * Snapshot a `BufferSource` member inside an algorithm dictionary AFTER all dictionary getters ran.
 * Maps non-BufferSource objects to `{}` so the codec never walks cyclic/throwing objects while
 * Node still produces its exact `ERR_INVALID_ARG_TYPE`; rejects oversized buffers before copying.
 */
function snapshotBufferSource(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return v;
  if (isSharedArrayBuffer(v)) return v;
  if (tries(abByteLength, v)) {
    if (isDetachedAb(v)) return new ArrayBufferOf(0);
    const len = reflectApply(abByteLength, v, []) as number;
    if (len > MAX_SUBTLE_BYTES) {
      throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${MAX_SUBTLE_BYTES} bytes`);
    }
    const copy = new Uint8ArrayOf(len);
    if (len > 0) reflectApply(uint8Set, copy, [new Uint8ArrayOf(v as ArrayBuffer, 0, len)]);
    return reflectApply(taBuffer, copy, []) as ArrayBuffer;
  }
  const tag = reflectApply(taTag, v, []) as string | undefined;
  if (tag !== undefined) {
    const buf = reflectApply(taBuffer, v, []) as object;
    if (isSharedArrayBuffer(buf)) return v;
    if (isDetachedAb(buf)) {
      const empty = new Uint8ArrayOf(0);
      return tag === 'Uint8Array'
        ? empty
        : new DataViewOf(reflectApply(taBuffer, empty, []) as ArrayBuffer);
    }
    const off = reflectApply(taByteOffset, v, []) as number;
    const len = reflectApply(taByteLength, v, []) as number;
    if (len > MAX_SUBTLE_BYTES) {
      throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${MAX_SUBTLE_BYTES} bytes`);
    }
    const copy = new Uint8ArrayOf(len);
    if (len > 0) reflectApply(uint8Set, copy, [new Uint8ArrayOf(buf as ArrayBuffer, off, len)]);
    return tag === 'Uint8Array'
      ? copy
      : new DataViewOf(reflectApply(taBuffer, copy, []) as ArrayBuffer);
  }
  if (tries(dvBuffer, v)) {
    const buf = reflectApply(dvBuffer, v, []) as object;
    if (isSharedArrayBuffer(buf)) return v;
    // Detached/OOB DataView throws V8's TypeError (byteLength before byteOffset, matching Node).
    const len = reflectApply(dvByteLength, v, []) as number;
    const off = reflectApply(dvByteOffset, v, []) as number;
    if (len > MAX_SUBTLE_BYTES) {
      throw new SubtleCodecLimit(`SubtleCrypto payload exceeds ${MAX_SUBTLE_BYTES} bytes`);
    }
    const copy = new Uint8ArrayOf(len);
    if (len > 0) reflectApply(uint8Set, copy, [new Uint8ArrayOf(buf as ArrayBuffer, off, len)]);
    return new DataViewOf(reflectApply(taBuffer, copy, []) as ArrayBuffer);
  }
  // Non-BufferSource object: replace with `{}` so codec never traverses cycles/throwing getters.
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

/**
 * WebIDL `sequence<DOMString>` conversion (`keyUsages`, JWK `key_ops`).
 * Always invokes `v[Symbol.iterator]` when `v` is an object — including Arrays with an overridden
 * `Symbol.iterator` — and captures `iter.next` once per iterator.
 */
function convertStringSequence(v: unknown): unknown {
  if (!isObjectLike(v)) return v;
  const iterFn = (v as Record<symbol, unknown>)[SymbolIterator];
  if (typeof iterFn !== 'function') return {};
  const iter = reflectApply(iterFn as Fn, v, []) as { next?: Fn } | null;
  if (!isObjectLike(iter)) return {};
  const nextFn = iter.next;
  if (typeof nextFn !== 'function') return {};
  const out: (string | symbol)[] = [];
  for (;;) {
    const step = reflectApply(nextFn, iter, []) as { done?: boolean; value?: unknown };
    if (step.done) break;
    if (out.length >= MAX_SUBTLE_NODES) {
      throw new SubtleCodecLimit(`sequence exceeds ${MAX_SUBTLE_NODES} entries`);
    }
    defineData(out, out.length, toDomString(step.value));
  }
  return out;
}

/** Pass genuine guest `CryptoKey` untouched (codec emits key ref); non-keys become `{}` for Node's ERR_INVALID_ARG_TYPE. */
function passKey(v: unknown, getKeyId: (o: object) => number | undefined): unknown {
  return isObjectLike(v) && getKeyId(v) !== undefined ? v : isObjectLike(v) ? {} : v;
}

interface PendingBuffer {
  readonly target: Record<string, unknown>;
  readonly key: string;
  readonly raw: unknown;
}

type AlgRole = 'digest' | 'generateKey' | 'importKey' | 'encrypt' | 'sign' | 'deriveBits' | 'kem';

function roleForOp(op: string): AlgRole {
  switch (op) {
    case 'digest':
      return 'digest';
    case 'generateKey':
      return 'generateKey';
    case 'importKey':
    case 'exportKey':
      return 'importKey';
    case 'encrypt':
    case 'decrypt':
    case 'wrapKey':
    case 'unwrapKey':
      return 'encrypt';
    case 'sign':
    case 'verify':
      return 'sign';
    case 'deriveBits':
    case 'deriveKey':
      return 'deriveBits';
    default:
      return 'kem';
  }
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
  const readHashRef = (): void => {
    const val = obj.hash;
    if (val !== undefined) {
      hasHash = true;
      rawHash = val;
    }
  };

  if (role === 'digest') {
    if (upper === 'CSHAKE128' || upper === 'CSHAKE256') {
      readBuf('customization');
      readBuf('functionName');
      readNum('outputLength');
    } else if (upper === 'SHAKE128' || upper === 'SHAKE256') {
      readNum('outputLength');
    }
  } else if (role === 'generateKey') {
    switch (upper) {
      case 'HMAC':
        readHashRef();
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
      default:
        break;
    }
  } else if (role === 'importKey') {
    switch (upper) {
      case 'HMAC':
      case 'RSASSA-PKCS1-V1_5':
      case 'RSA-PSS':
      case 'RSA-OAEP':
        readHashRef();
        break;
      case 'ECDSA':
      case 'ECDH':
        readStr('namedCurve');
        break;
      default:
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
      default:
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
      default:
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
      default:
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
  if (!isObjectLike(v) || isBufferSource(v)) return v;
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
    const iterFn = isObjectLike(oth) ? (oth as Record<symbol, unknown>)[SymbolIterator] : undefined;
    const iter =
      typeof iterFn === 'function' ? (reflectApply(iterFn as Fn, oth, []) as { next?: Fn }) : null;
    const nextFn = isObjectLike(iter) ? iter.next : undefined;
    if (typeof nextFn !== 'function') {
      defineData(out, 'oth', isObjectLike(oth) ? {} : oth);
    } else {
      const primes: unknown[] = [];
      for (;;) {
        const step = reflectApply(nextFn, iter, []) as { done?: boolean; value?: unknown };
        if (step.done) break;
        if (primes.length >= MAX_SUBTLE_NODES) {
          throw new SubtleCodecLimit(`JWK oth exceeds ${MAX_SUBTLE_NODES} entries`);
        }
        const item = step.value;
        if (isObjectLike(item)) {
          const pObj = item as Record<string, unknown>;
          const pOut: Record<string, unknown> = {};
          for (let j = 0; j < JWK_OTH_FIELDS.length; j++) {
            const f = JWK_OTH_FIELDS[j] as string;
            if (pObj[f] !== undefined) defineData(pOut, f, toDomString(pObj[f]));
          }
          defineData(primes, primes.length, pOut);
        } else {
          defineData(primes, primes.length, item);
        }
      }
      defineData(out, 'oth', primes);
    }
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
  const set = (idx: number, val: unknown): void => defineData(out, idx, val);

  switch (op) {
    case 'digest': {
      // Node validates data BufferSource before normalizing algorithm.
      const data = validateDataBufferSource(args[1], 'digest', '2nd');
      set(0, convertAlgorithm(args[0], 'digest', getKeyId));
      set(1, data);
      break;
    }
    case 'encrypt':
    case 'decrypt':
    case 'sign': {
      const role: AlgRole = op === 'sign' ? 'sign' : 'encrypt';
      const data = validateDataBufferSource(args[2], op, '3rd');
      set(0, convertAlgorithm(args[0], role, getKeyId));
      set(1, passKey(args[1], getKeyId));
      set(2, data);
      break;
    }
    case 'verify': {
      const sig = validateDataBufferSource(args[2], 'verify', '3rd');
      const data = validateDataBufferSource(args[3], 'verify', '4th');
      set(0, convertAlgorithm(args[0], 'sign', getKeyId));
      set(1, passKey(args[1], getKeyId));
      set(2, sig);
      set(3, data);
      break;
    }
    case 'generateKey': {
      // Node converts usages before normalizing algorithm.
      const extractable = BooleanOf(args[1]);
      const usages = convertStringSequence(args[2]);
      const alg = convertAlgorithm(args[0], 'generateKey', getKeyId);
      set(0, alg);
      set(1, extractable);
      set(2, usages);
      break;
    }
    case 'deriveBits': {
      set(0, convertAlgorithm(args[0], 'deriveBits', getKeyId));
      set(1, passKey(args[1], getKeyId));
      if (args.length >= 3) {
        const rawLen = args[2];
        set(2, rawLen === undefined || rawLen === null ? rawLen : toNumber(rawLen));
      }
      break;
    }
    case 'deriveKey': {
      // Node converts usages before normalizing algorithms.
      const extractable = BooleanOf(args[3]);
      const usages = convertStringSequence(args[4]);
      const alg1 = convertAlgorithm(args[0], 'deriveBits', getKeyId);
      const alg2 = convertAlgorithm(args[2], 'generateKey', getKeyId);
      set(0, alg1);
      set(1, passKey(args[1], getKeyId));
      set(2, alg2);
      set(3, extractable);
      set(4, usages);
      break;
    }
    case 'importKey': {
      // Node converts format -> keyData -> usages -> algorithm.
      const fmt = toDomString(args[0]);
      const keyData =
        fmt === 'jwk'
          ? convertJwk(args[1])
          : typeof fmt === 'string' && hasOwn(BUFFER_KEY_FORMATS, fmt)
            ? validateDataBufferSource(args[1], 'importKey', '2nd')
            : isObjectLike(args[1]) && !isBufferSource(args[1])
              ? {}
              : args[1];
      const extractable = BooleanOf(args[3]);
      const usages = convertStringSequence(args[4]);
      const alg = convertAlgorithm(args[2], 'importKey', getKeyId);
      set(0, fmt);
      set(1, keyData);
      set(2, alg);
      set(3, extractable);
      set(4, usages);
      break;
    }
    case 'exportKey':
      set(0, toDomString(args[0]));
      set(1, passKey(args[1], getKeyId));
      break;
    case 'wrapKey':
      set(0, toDomString(args[0]));
      set(1, passKey(args[1], getKeyId));
      set(2, passKey(args[2], getKeyId));
      set(3, convertAlgorithm(args[3], 'encrypt', getKeyId));
      break;
    case 'unwrapKey': {
      // Node converts format -> usages -> wrapAlg -> unwrappedAlg.
      const fmt = toDomString(args[0]);
      const wrapped =
        typeof fmt === 'string' && (fmt === 'jwk' || hasOwn(BUFFER_KEY_FORMATS, fmt))
          ? validateDataBufferSource(args[1], 'unwrapKey', '2nd')
          : isObjectLike(args[1]) && !isBufferSource(args[1])
            ? {}
            : args[1];
      const extractable = BooleanOf(args[5]);
      const usages = convertStringSequence(args[6]);
      const wrapAlg = convertAlgorithm(args[3], 'encrypt', getKeyId);
      const unwrappedAlg = convertAlgorithm(args[4], 'importKey', getKeyId);
      set(0, fmt);
      set(1, wrapped);
      set(2, passKey(args[2], getKeyId));
      set(3, wrapAlg);
      set(4, unwrappedAlg);
      set(5, extractable);
      set(6, usages);
      break;
    }
    case 'getPublicKey':
      set(0, passKey(args[0], getKeyId));
      set(1, convertStringSequence(args[1]));
      break;
    case 'encapsulateBits':
      set(0, convertAlgorithm(args[0], 'kem', getKeyId));
      set(1, passKey(args[1], getKeyId));
      break;
    case 'encapsulateKey': {
      const extractable = BooleanOf(args[3]);
      const usages = convertStringSequence(args[4]);
      const alg1 = convertAlgorithm(args[0], 'kem', getKeyId);
      const alg2 = convertAlgorithm(args[2], 'generateKey', getKeyId);
      set(0, alg1);
      set(1, passKey(args[1], getKeyId));
      set(2, alg2);
      set(3, extractable);
      set(4, usages);
      break;
    }
    case 'decapsulateBits': {
      const ct = validateDataBufferSource(args[2], 'decapsulateBits', '3rd');
      set(0, convertAlgorithm(args[0], 'kem', getKeyId));
      set(1, passKey(args[1], getKeyId));
      set(2, ct);
      break;
    }
    case 'decapsulateKey': {
      const ct = validateDataBufferSource(args[2], 'decapsulateKey', '3rd');
      const extractable = BooleanOf(args[4]);
      const usages = convertStringSequence(args[5]);
      const alg1 = convertAlgorithm(args[0], 'kem', getKeyId);
      const alg2 = convertAlgorithm(args[3], 'generateKey', getKeyId);
      set(0, alg1);
      set(1, passKey(args[1], getKeyId));
      set(2, ct);
      set(3, alg2);
      set(4, extractable);
      set(5, usages);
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
  if (hasThird && op === 'deriveBits') {
    // Node converts numeric length before/outside algorithm normalization (throws on BigInt/valueOf throw).
    defineData(out, 2, args[2] === null ? null : toNumber(args[2]));
  }
  try {
    defineData(out, 1, convertAlgorithm(args[1], roleForOp(op), getKeyId));
    if (
      hasThird &&
      (op === 'deriveKey' ||
        op === 'wrapKey' ||
        op === 'unwrapKey' ||
        op === 'encapsulateKey' ||
        op === 'decapsulateKey')
    ) {
      const thirdRole: AlgRole =
        op === 'unwrapKey' || op === 'wrapKey' ? 'importKey' : 'generateKey';
      defineData(out, 2, convertAlgorithm(args[2], thirdRole, getKeyId));
    }
  } catch {
    return null;
  }
  return out;
}
