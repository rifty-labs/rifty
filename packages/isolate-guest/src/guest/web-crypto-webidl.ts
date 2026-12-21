/**
 * Operation-specific WebIDL dictionary, sequence, and primitive conversion for guest `crypto.subtle`
 * (ADR-0625): runs inside the guest realm before wire encoding so WebCrypto reads ONLY relevant
 * algorithm/JWK members in Node v24.16.0's WebIDL order (inherited `name` first, then own members),
 * honors non-enumerable prototype getters and custom `Symbol.iterator` on Arrays/Sets, ignores
 * unrelated getters, snapshots `BufferSource` bytes at read time, and validates arity synchronously.
 */
import { MAX_SUBTLE_DEPTH, SubtleCodecLimit, type SubtleOp } from '../subtle-codec.ts';

type Fn = (...args: never[]) => unknown;
const { apply: reflectApply } = Reflect;
const { defineProperty, getOwnPropertyDescriptor, getPrototypeOf } = Object;
const TypeErrorOf = TypeError;
const NumberOf = Number;
const BooleanOf = Boolean;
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

const MAX_ITERABLE_ITEMS = 1024;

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

/** Snapshot a `BufferSource` field inside an algorithm dictionary at WebIDL read time. */
function snapshotBufferSource(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return v;
  if (isSharedArrayBuffer(v)) return v;
  if (tries(abByteLength, v)) {
    if (isDetachedAb(v)) return new ArrayBuffer(0);
    const len = reflectApply(abByteLength, v, []) as number;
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
    const copy = new Uint8ArrayOf(len);
    if (len > 0) reflectApply(uint8Set, copy, [new Uint8ArrayOf(buf as ArrayBuffer, off, len)]);
    return new DataViewOf(reflectApply(taBuffer, copy, []) as ArrayBuffer);
  }
  return v;
}

/** WebIDL `DOMString` conversion (`${v}` triggers `toString`/`valueOf`, throws on Symbol). */
function toDomString(v: unknown): string {
  return `${v as string}`;
}

/** WebIDL numeric member conversion (invokes `valueOf`, throws on Symbol/BigInt). */
function toNumber(v: unknown): number {
  return NumberOf(v);
}

/**
 * WebIDL `sequence<DOMString>` conversion (`keyUsages`, JWK `key_ops`).
 * Always invokes `v[Symbol.iterator]` when `v` is an object — including Arrays with an overridden
 * `Symbol.iterator` — so custom iterators and `Set`s match Node v24.16.0.
 */
function convertStringSequence(v: unknown): unknown {
  if (!isObjectLike(v)) return v;
  const iterFn = (v as Record<symbol, unknown>)[SymbolIterator];
  if (typeof iterFn !== 'function') return v;
  const iter = reflectApply(iterFn as Fn, v, []) as { next?: Fn } | null;
  if (!isObjectLike(iter) || typeof iter.next !== 'function') return v;
  const out: string[] = [];
  for (;;) {
    const step = reflectApply(iter.next, iter, []) as { done?: boolean; value?: unknown };
    if (step.done) break;
    if (out.length >= MAX_ITERABLE_ITEMS) {
      throw new SubtleCodecLimit(`sequence exceeds ${MAX_ITERABLE_ITEMS} entries`);
    }
    defineData(out, out.length, toDomString(step.value));
  }
  return out;
}

/** Convert an `AlgorithmIdentifier` (`object` or `DOMString`) in WebIDL member order. */
function convertAlgorithm(
  v: unknown,
  getKeyId: (o: object) => number | undefined,
  depth = 0,
): unknown {
  if (typeof v === 'string') return v;
  if (!isObjectLike(v)) return toDomString(v);
  if (depth >= MAX_SUBTLE_DEPTH) {
    throw new SubtleCodecLimit(`SubtleCrypto value nests deeper than ${MAX_SUBTLE_DEPTH}`);
  }
  const obj = v as Record<string, unknown>;
  // WebIDL reads inherited `Algorithm.name` FIRST before any subtype member (e.g. `iv`).
  const rawName = obj.name;
  if (rawName === undefined) return {};
  const name = toDomString(rawName);
  const out: Record<string, unknown> = {};
  defineData(out, 'name', name);

  const upper = reflectApply(stringToUpperCase, name, []) as string;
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
    if (val !== undefined) defineData(out, k, snapshotBufferSource(val));
  };
  const readHash = (): void => {
    const val = obj.hash;
    if (val !== undefined) defineData(out, 'hash', convertAlgorithm(val, getKeyId, depth + 1));
  };

  // Lexicographical WebIDL member order per algorithm family (after inherited `name`).
  switch (upper) {
    case 'HMAC':
      readHash();
      readNum('length');
      break;
    case 'AES-GCM':
    case 'AES-OCB':
      readBuf('additionalData');
      readBuf('iv');
      readNum('length');
      readNum('tagLength');
      break;
    case 'AES-CBC':
      readBuf('iv');
      readNum('length');
      break;
    case 'AES-CTR':
      readBuf('counter');
      readNum('length');
      break;
    case 'AES-KW':
      readNum('length');
      break;
    case 'CHACHA20-POLY1305':
      readBuf('additionalData');
      readBuf('iv');
      break;
    case 'RSASSA-PKCS1-V1_5':
      readHash();
      readNum('modulusLength');
      readBuf('publicExponent');
      break;
    case 'RSA-PSS':
      readHash();
      readNum('modulusLength');
      readBuf('publicExponent');
      readNum('saltLength');
      break;
    case 'RSA-OAEP':
      readHash();
      readBuf('label');
      readNum('modulusLength');
      readBuf('publicExponent');
      break;
    case 'ECDSA':
      readHash();
      readStr('namedCurve');
      break;
    case 'ECDH':
    case 'X25519':
    case 'X448': {
      readStr('namedCurve');
      const pub = obj.public;
      if (pub !== undefined) {
        defineData(out, 'public', isObjectLike(pub) && getKeyId(pub) !== undefined ? pub : {});
      }
      break;
    }
    case 'ED448':
      readBuf('context');
      break;
    case 'SHAKE128':
    case 'SHAKE256':
      readNum('length');
      break;
    case 'PBKDF2':
      readHash();
      readNum('iterations');
      readBuf('salt');
      break;
    case 'HKDF':
      readHash();
      readBuf('info');
      readBuf('salt');
      break;
    case 'CSHAKE128':
    case 'CSHAKE256':
      readBuf('customization');
      readBuf('functionName');
      readNum('length');
      break;
    case 'KMAC128':
    case 'KMAC256':
      readBuf('customization');
      readNum('length');
      break;
    case 'ML-DSA-44':
    case 'ML-DSA-65':
    case 'ML-DSA-87':
      readBuf('context');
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
      // SHA-*, SHA3-*, Ed25519/Ed448/X25519/X448, ML-KEM-*, and unknown names need only `name`.
      break;
  }
  return out;
}

const JWK_STRING_FIELDS = [
  'alg',
  'crv',
  'd',
  'dp',
  'dq',
  'e',
  'k',
  'kty',
  'n',
  'p',
  'priv',
  'pub',
  'q',
  'qi',
  'use',
  'x',
  'y',
] as const;

/** WebIDL `JsonWebKey` conversion: reads only RFC 7517 / WebCrypto JWK members. */
function convertJwk(v: unknown): unknown {
  if (!isObjectLike(v) || isBufferSource(v)) return v;
  const obj = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (let i = 0; i < JWK_STRING_FIELDS.length; i++) {
    const field = JWK_STRING_FIELDS[i] as string;
    const val = obj[field];
    if (val !== undefined) defineData(out, field, toDomString(val));
  }
  const ext = obj.ext;
  if (ext !== undefined) defineData(out, 'ext', BooleanOf(ext));
  const keyOps = obj.key_ops;
  if (keyOps !== undefined) defineData(out, 'key_ops', convertStringSequence(keyOps));
  const oth = obj.oth;
  if (oth !== undefined && isObjectLike(oth)) {
    const iterFn = (oth as Record<symbol, unknown>)[SymbolIterator];
    if (typeof iterFn === 'function') {
      const iter = reflectApply(iterFn as Fn, oth, []) as { next?: Fn } | null;
      if (isObjectLike(iter) && typeof iter.next === 'function') {
        const primes: unknown[] = [];
        for (;;) {
          const step = reflectApply(iter.next, iter, []) as { done?: boolean; value?: unknown };
          if (step.done) break;
          if (primes.length >= MAX_ITERABLE_ITEMS) {
            throw new SubtleCodecLimit(`JWK oth exceeds ${MAX_ITERABLE_ITEMS} entries`);
          }
          const item = step.value;
          if (isObjectLike(item)) {
            const pObj = item as Record<string, unknown>;
            const pOut: Record<string, unknown> = {};
            for (const f of ['d', 'r', 't'] as const) {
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
  }
  return out;
}

/** Pass genuine guest `CryptoKey` untouched (codec emits key ref); non-keys become `{}` for Node's ERR_INVALID_ARG_TYPE. */
function passKey(v: unknown, getKeyId: (o: object) => number | undefined): unknown {
  return isObjectLike(v) && getKeyId(v) !== undefined ? v : isObjectLike(v) ? {} : v;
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
  const push = (val: unknown): void => defineData(out, out.length, val);

  switch (op) {
    case 'digest':
      push(convertAlgorithm(args[0], getKeyId));
      push(args[1]);
      break;
    case 'encrypt':
    case 'decrypt':
    case 'sign':
      push(convertAlgorithm(args[0], getKeyId));
      push(passKey(args[1], getKeyId));
      push(args[2]);
      break;
    case 'verify':
      push(convertAlgorithm(args[0], getKeyId));
      push(passKey(args[1], getKeyId));
      push(args[2]);
      push(args[3]);
      break;
    case 'generateKey':
      push(convertAlgorithm(args[0], getKeyId));
      push(BooleanOf(args[1]));
      push(convertStringSequence(args[2]));
      break;
    case 'deriveBits':
      push(convertAlgorithm(args[0], getKeyId));
      push(passKey(args[1], getKeyId));
      if (args.length >= 3) {
        const rawLen = args[2];
        push(rawLen === undefined || rawLen === null ? rawLen : toNumber(rawLen));
      }
      break;
    case 'deriveKey':
      push(convertAlgorithm(args[0], getKeyId));
      push(passKey(args[1], getKeyId));
      push(convertAlgorithm(args[2], getKeyId));
      push(BooleanOf(args[3]));
      push(convertStringSequence(args[4]));
      break;
    case 'importKey': {
      const fmt = toDomString(args[0]);
      push(fmt);
      push(fmt === 'jwk' ? convertJwk(args[1]) : args[1]);
      push(convertAlgorithm(args[2], getKeyId));
      push(BooleanOf(args[3]));
      push(convertStringSequence(args[4]));
      break;
    }
    case 'exportKey':
      push(toDomString(args[0]));
      push(passKey(args[1], getKeyId));
      break;
    case 'wrapKey':
      push(toDomString(args[0]));
      push(passKey(args[1], getKeyId));
      push(passKey(args[2], getKeyId));
      push(convertAlgorithm(args[3], getKeyId));
      break;
    case 'unwrapKey':
      push(toDomString(args[0]));
      push(args[1]);
      push(passKey(args[2], getKeyId));
      push(convertAlgorithm(args[3], getKeyId));
      push(convertAlgorithm(args[4], getKeyId));
      push(BooleanOf(args[5]));
      push(convertStringSequence(args[6]));
      break;
    case 'getPublicKey':
      push(passKey(args[0], getKeyId));
      push(convertStringSequence(args[1]));
      break;
    case 'encapsulateBits':
      push(convertAlgorithm(args[0], getKeyId));
      push(passKey(args[1], getKeyId));
      break;
    case 'encapsulateKey':
      push(convertAlgorithm(args[0], getKeyId));
      push(passKey(args[1], getKeyId));
      push(convertAlgorithm(args[2], getKeyId));
      push(BooleanOf(args[3]));
      push(convertStringSequence(args[4]));
      break;
    case 'decapsulateBits':
      push(convertAlgorithm(args[0], getKeyId));
      push(passKey(args[1], getKeyId));
      push(args[2]);
      break;
    case 'decapsulateKey':
      push(convertAlgorithm(args[0], getKeyId));
      push(passKey(args[1], getKeyId));
      push(args[2]);
      push(convertAlgorithm(args[3], getKeyId));
      push(BooleanOf(args[4]));
      push(convertStringSequence(args[5]));
      break;
  }
  return out;
}

/** Validate arity and convert arguments for synchronous `SubtleCrypto.supports`. */
export function prepareSupportsArgs(
  args: readonly unknown[],
  getKeyId: (o: object) => number | undefined,
): unknown[] {
  if (args.length < 2) throw missingArgsError('supports', 2, args.length);
  const op = toDomString(args[0]);
  const out: unknown[] = [];
  defineData(out, 0, op);
  defineData(out, 1, convertAlgorithm(args[1], getKeyId));
  if (args.length >= 3 && args[2] !== undefined) {
    if (
      op === 'deriveKey' ||
      op === 'unwrapKey' ||
      op === 'encapsulateKey' ||
      op === 'decapsulateKey'
    ) {
      defineData(out, 2, convertAlgorithm(args[2], getKeyId));
    } else if (op === 'deriveBits') {
      defineData(out, 2, args[2] === null ? null : toNumber(args[2]));
    }
  }
  return out;
}
