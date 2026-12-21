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
const { defineProperty, getOwnPropertyDescriptor, getPrototypeOf } = Object;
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
const stringToLowerCase = String.prototype.toLowerCase as Fn;
const stringStartsWith = String.prototype.startsWith as Fn;
const getter = (proto: object, key: PropertyKey): Fn =>
  getOwnPropertyDescriptor(proto, key)?.get as Fn;
const abByteLength = getter(ArrayBuffer.prototype, 'byteLength');
const abDetached = getter(ArrayBuffer.prototype, 'detached') as Fn | undefined;
const TypedArrayProto = getPrototypeOf(Uint8Array.prototype) as object;
const taTag = getter(TypedArrayProto, Symbol.toStringTag);
const taBuffer = getter(TypedArrayProto, 'buffer');
const taByteOffset = getter(TypedArrayProto, 'byteOffset');
const taByteLength = getter(TypedArrayProto, 'byteLength');
const dvBuffer = getter(DataView.prototype, 'buffer');
const dvByteOffset = getter(DataView.prototype, 'byteOffset');
const dvByteLength = getter(DataView.prototype, 'byteLength');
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

let sabByteLength: Fn | undefined;
let domExceptionCtor: new (message?: string, name?: string) => Error = Error;
export function bindWebIdlSharedArrayBuffer(Ctor: SharedArrayBufferConstructor): void {
  sabByteLength = getOwnPropertyDescriptor(Ctor.prototype, 'byteLength')?.get as Fn | undefined;
}
export function bindWebIdlDomException(Ctor: new (message?: string, name?: string) => Error): void {
  domExceptionCtor = Ctor;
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

function codedTypeError(code: string, message: string): TypeError {
  const err = new TypeErrorOf(message);
  defineData(err, 'code', code);
  return err;
}

function missingArgsError(op: string, required: number, present: number): TypeError {
  return codedTypeError(
    'ERR_MISSING_ARGS',
    `Failed to execute '${op}' on 'SubtleCrypto': ${required} argument${required === 1 ? '' : 's'} required, but only ${present} present.`,
  );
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

/** Validate top-level `BufferSource` synchronously before encoding (incl. during `process.on('exit')`). */
function validateDataBufferSource(v: unknown, op: string, ordinal: string): unknown {
  const argErr = (detail: string): TypeError =>
    codedTypeError(
      'ERR_INVALID_ARG_TYPE',
      `Failed to execute '${op}' on 'SubtleCrypto': ${ordinal} argument ${detail}`,
    );
  const notBuf = () => argErr('is not instance of ArrayBuffer, Buffer, TypedArray, or DataView.');
  const sabView = () => argErr('is a view on a SharedArrayBuffer, which is not allowed.');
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

/** WebIDL `sequence<KeyUsage>` conversion: validates sequence and each enum element per step as in Node. */
function convertKeyUsages(v: unknown, op: string, ordinal: string): string[] {
  const res = isObjectLike(v)
    ? readIterable(v, 'sequence', (item, idx) => {
        const s = typeof item === 'symbol' ? StringOf(item) : `${item as string}`;
        if (!(reflectApply(setHas, VALID_KEY_USAGES, [s]) as boolean)) {
          throw codedTypeError(
            'ERR_INVALID_ARG_VALUE',
            `Failed to execute '${op}' on 'SubtleCrypto': ${ordinal} argument[${idx}] value '${s}' is not a valid enum value of type KeyUsage.`,
          );
        }
        return s;
      })
    : null;
  if (res === null) {
    throw codedTypeError(
      'ERR_INVALID_ARG_TYPE',
      `Failed to execute '${op}' on 'SubtleCrypto': ${ordinal} argument can not be converted to sequence.`,
    );
  }
  return res;
}

/** Pass genuine guest `CryptoKey` untouched (codec emits key ref); non-keys become `{}` for Node's ERR_INVALID_ARG_TYPE. */
function passKey(v: unknown, getKeyId: (o: object) => number | undefined): unknown {
  return isObjectLike(v) && getKeyId(v) !== undefined ? v : isObjectLike(v) ? {} : v;
}

function rejectSymbolAlg(v: unknown, op: string, ordinal = '1st'): void {
  if (typeof v === 'symbol') {
    throw codedTypeError(
      'ERR_INVALID_ARG_TYPE',
      `Failed to execute '${op}' on 'SubtleCrypto': ${ordinal} argument is a Symbol and cannot be converted to a string.`,
    );
  }
}

function convertDeriveBitsLength(v: unknown, op: string): unknown {
  if (v === undefined || v === null) return v;
  if (typeof v === 'bigint' || typeof v === 'symbol') {
    const kind = typeof v === 'bigint' ? 'BigInt' : 'Symbol';
    throw codedTypeError(
      'ERR_INVALID_ARG_TYPE',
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
  throw codedTypeError(
    'ERR_INVALID_ARG_TYPE',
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
  if (op === 'digest' || op === 'generateKey' || op === 'importKey') return op;
  if (op === 'encrypt' || op === 'decrypt' || op === 'wrapKey' || op === 'unwrapKey') {
    return 'encrypt';
  }
  if (op === 'sign' || op === 'verify') return 'sign';
  return op === 'deriveBits' || op === 'deriveKey' ? 'deriveBits' : 'kem';
}

function thirdRoleForSupports(op: string): AlgRole | undefined {
  if (op === 'deriveKey') return 'generateKey';
  if (op === 'wrapKey') return 'kem';
  return op === 'unwrapKey' || op === 'encapsulateKey' || op === 'decapsulateKey'
    ? 'importKey'
    : undefined;
}

/** Convert `AlgorithmIdentifier` per Node v24.16.0 `kAlgorithmDefinitions` (deferred BufferSource + step-10 hash). */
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
  const readHashRef = (dictName: string): void => {
    const val = obj.hash;
    if (val === undefined) {
      throw codedTypeError(
        'ERR_MISSING_OPTION',
        `Failed to normalize algorithm: passed algorithm can not be converted to '${dictName}' because 'hash' is required in '${dictName}'.`,
      );
    }
    if (typeof val === 'symbol') {
      throw codedTypeError(
        'ERR_INVALID_ARG_TYPE',
        `Failed to normalize algorithm: 'hash' of '${dictName}' (passed algorithm) is a Symbol and cannot be converted to a string.`,
      );
    }
    const hName =
      typeof val === 'string'
        ? val
        : isObjectLike(val)
          ? (val as Record<string, unknown>).name
          : undefined;
    const ok =
      typeof hName === 'string' &&
      (reflectApply(stringStartsWith, reflectApply(stringToLowerCase, hName, []) as string, [
        'sha',
      ]) as boolean);
    if (!ok)
      throw new domExceptionCtor(
        `Only SHA hashes are supported in ${dictName}`,
        'NotSupportedError',
      );
    hasHash = true;
    rawHash = val;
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
        readHashRef('HmacKeyGenParams');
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
        readHashRef('RsaHashedKeyGenParams');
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
        readHashRef('HmacImportParams');
        readNum('length');
        break;
      case 'KMAC128':
      case 'KMAC256':
        readNum('length');
        break;
      case 'RSASSA-PKCS1-V1_5':
      case 'RSA-PSS':
      case 'RSA-OAEP':
        readHashRef('RsaHashedImportParams');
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
        readHashRef('EcdsaParams');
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
        readHashRef('Pbkdf2Params');
        readNum('iterations');
        readBuf('salt');
        break;
      case 'HKDF':
        readHashRef('HkdfParams');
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
    const h = convertAlgorithmInner(rawHash, 'digest', getKeyId, pendingBuffers, depth + 1);
    defineData(out, 'hash', h);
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
      rejectSymbolAlg(args[0], 'digest');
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
      rejectSymbolAlg(args[0], 'generateKey');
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
      rejectSymbolAlg(args[2], 'deriveKey', '3rd');
      const ext = BooleanOf(args[3]);
      const u = convertKeyUsages(args[4], 'deriveKey', '5th');
      const a1 = convertAlgorithm(args[0], 'deriveBits', getKeyId);
      const a2 = convertAlgorithm(args[2], 'generateKey', getKeyId);
      fill(a1, key, a2, ext, u);
      break;
    }
    case 'importKey': {
      const fmt = toDomString(args[0]);
      if (!isValidKeyFmt(fmt)) {
        fill(fmt, {}, {}, false, []);
        break;
      }
      const keyData =
        fmt === 'jwk' ? convertJwk(args[1]) : validateDataBufferSource(args[1], 'importKey', '2nd');
      rejectSymbolAlg(args[2], 'importKey', '3rd');
      const ext = BooleanOf(args[3]);
      const u = convertKeyUsages(args[4], 'importKey', '5th');
      fill(fmt, keyData, convertAlgorithm(args[2], 'importKey', getKeyId), ext, u);
      break;
    }
    case 'exportKey': {
      const fmt = toDomString(args[0]);
      fill(fmt, isValidKeyFmt(fmt) ? assertKey(args[1], getKeyId, 'exportKey', '2nd') : {});
      break;
    }
    case 'wrapKey': {
      const fmt = toDomString(args[0]);
      if (!isValidKeyFmt(fmt)) {
        fill(fmt, {}, {}, {});
        break;
      }
      const key = assertKey(args[1], getKeyId, 'wrapKey', '2nd');
      const wrapKey = assertKey(args[2], getKeyId, 'wrapKey', '3rd');
      rejectSymbolAlg(args[3], 'wrapKey', '4th');
      fill(fmt, key, wrapKey, convertAlgorithm(args[3], 'encrypt', getKeyId));
      break;
    }
    case 'unwrapKey': {
      const fmt = toDomString(args[0]);
      if (!isValidKeyFmt(fmt)) {
        fill(fmt, {}, {}, {}, {}, false, []);
        break;
      }
      const wrapped = validateDataBufferSource(args[1], 'unwrapKey', '2nd');
      const unwrapKey = assertKey(args[2], getKeyId, 'unwrapKey', '3rd');
      rejectSymbolAlg(args[3], 'unwrapKey', '4th');
      rejectSymbolAlg(args[4], 'unwrapKey', '5th');
      const ext = BooleanOf(args[5]);
      const u = convertKeyUsages(args[6], 'unwrapKey', '7th');
      const wAlg = convertAlgorithm(args[3], 'encrypt', getKeyId);
      const uAlg = convertAlgorithm(args[4], 'importKey', getKeyId);
      fill(fmt, wrapped, unwrapKey, wAlg, uAlg, ext, u);
      break;
    }
    case 'getPublicKey':
      fill(assertKey(args[0], getKeyId, op, '1st'), convertKeyUsages(args[1], op, '2nd'));
      break;
    case 'encapsulateBits': {
      rejectSymbolAlg(args[0], op);
      const key = assertKey(args[1], getKeyId, op, '2nd');
      fill(convertAlgorithm(args[0], 'kem', getKeyId), key);
      break;
    }
    case 'encapsulateKey': {
      rejectSymbolAlg(args[0], op);
      const key = assertKey(args[1], getKeyId, op, '2nd');
      rejectSymbolAlg(args[2], op, '3rd');
      const ext = BooleanOf(args[3]);
      const u = convertKeyUsages(args[4], op, '5th');
      const a1 = convertAlgorithm(args[0], 'kem', getKeyId);
      const a2 = convertAlgorithm(args[2], 'importKey', getKeyId);
      fill(a1, key, a2, ext, u);
      break;
    }
    case 'decapsulateBits': {
      rejectSymbolAlg(args[0], op);
      const key = assertKey(args[1], getKeyId, op, '2nd');
      const ct = validateDataBufferSource(args[2], op, '3rd');
      fill(convertAlgorithm(args[0], 'kem', getKeyId), key, ct);
      break;
    }
    case 'decapsulateKey': {
      rejectSymbolAlg(args[0], op);
      const key = assertKey(args[1], getKeyId, op, '2nd');
      const ct = validateDataBufferSource(args[2], op, '3rd');
      rejectSymbolAlg(args[3], op, '4th');
      const ext = BooleanOf(args[4]);
      const u = convertKeyUsages(args[5], op, '6th');
      const a1 = convertAlgorithm(args[0], 'kem', getKeyId);
      const a2 = convertAlgorithm(args[3], 'importKey', getKeyId);
      fill(a1, key, ct, a2, ext, u);
      break;
    }
  }
  return out;
}

/** Validate arity and convert args for sync `SubtleCrypto.supports`; returns `null` when normalization throws. */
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
  rejectSymbolAlg(args[1], 'supports', '2nd');
  const hasThird = args.length >= 3 && args[2] !== undefined;
  const thirdRole = hasThird ? thirdRoleForSupports(op) : undefined;
  let thirdVal: unknown;
  let hasThirdOut = false;
  if (hasThird && op === 'deriveBits') {
    thirdVal = convertDeriveBitsLength(args[2], 'supports');
    hasThirdOut = true;
  } else if (thirdRole !== undefined) {
    rejectSymbolAlg(args[2], 'supports', '3rd');
  }
  try {
    // Node normalizes additionalAlgorithm (3rd arg) BEFORE primary algorithm (2nd arg).
    if (thirdRole !== undefined) {
      thirdVal = convertAlgorithm(args[2], thirdRole, getKeyId);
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
