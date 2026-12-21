/**
 * Guest-side WebCrypto (`Crypto`, `SubtleCrypto`, `CryptoKey`, `globalThis.crypto`) backed by
 * Node v24's real `webcrypto.subtle` across `host-bridge.ts` (ADR-0625).
 *
 * Uses load-captured primordials on every internal lookup so guest prototype tampering cannot
 * forge handles, bypass brand checks, or corrupt bridge frames.
 */
import {
  type EncodedCryptoKeyMeta,
  type EncodedSubtleError,
  MAX_SUBTLE_BYTES,
  MAX_SUBTLE_IN_FLIGHT,
  MAX_SUBTLE_SUPPORTS_BYTES,
  SubtleCodecLimit,
  type SubtleOp,
  decodeSubtleError,
  decodeSubtleValue,
  decodeSupportsResult,
  encodeSubtleArgs,
} from '../subtle-codec.ts';
import { bridge } from './host-bridge.ts';
import { jsTransferable } from './node-internal.ts';

type Fn = (...args: never[]) => unknown;
type DomExceptionCtor = new (message?: string, name?: string) => Error;

// Primordials captured before any guest code runs.
const { apply: reflectApply, ownKeys } = Reflect;
const { create, defineProperty, getOwnPropertyDescriptor, getPrototypeOf, hasOwn } = Object;
const { isArray } = Array;
const ErrorOf = Error;
const TypeErrorOf = TypeError;
const RangeErrorOf = RangeError;
const PromiseOf = Promise;
const promiseReject = Promise.reject;
const MapOf = Map;
const WeakMapOf = WeakMap;
const WeakSetOf = WeakSet;
const Uint8ArrayOf = Uint8Array;
const FinalizationRegistryOf = FinalizationRegistry;
const mapGet = Map.prototype.get as Fn;
const mapSet = Map.prototype.set as Fn;
const mapDelete = Map.prototype.delete as Fn;
const weakMapGet = WeakMap.prototype.get as Fn;
const weakMapSet = WeakMap.prototype.set as Fn;
const weakSetAdd = WeakSet.prototype.add as Fn;
const weakSetHas = WeakSet.prototype.has as Fn;
const frRegister = FinalizationRegistry.prototype.register as Fn;
const TypedArrayProto = getPrototypeOf(Uint8Array.prototype) as object;
const taTag = getOwnPropertyDescriptor(TypedArrayProto, Symbol.toStringTag)?.get as Fn;
const taBuffer = getOwnPropertyDescriptor(TypedArrayProto, 'buffer')?.get as Fn;
const taByteOffset = getOwnPropertyDescriptor(TypedArrayProto, 'byteOffset')?.get as Fn;
const taByteLength = getOwnPropertyDescriptor(TypedArrayProto, 'byteLength')?.get as Fn;
const uint8Set = Uint8Array.prototype.set as Fn;
const uint8Slice = Uint8Array.prototype.slice as Fn;
const numberToString = Number.prototype.toString as Fn;
const stringPadStart = String.prototype.padStart as Fn;
const stringSlice = String.prototype.slice as Fn;
const stringStartsWith = String.prototype.startsWith as Fn;

const INTEGER_TAGS: Readonly<Record<string, 1>> = {
  __proto__: null,
  Int8Array: 1,
  Uint8Array: 1,
  Uint8ClampedArray: 1,
  Int16Array: 1,
  Uint16Array: 1,
  Int32Array: 1,
  Uint32Array: 1,
  BigInt64Array: 1,
  BigUint64Array: 1,
} as unknown as Readonly<Record<string, 1>>;

/** Op spec: `[methodName, webIdlLength, keyUsagesArgIndex?]`. */
const OP_SPECS: readonly (readonly [SubtleOp, number, number | undefined])[] = [
  ['encrypt', 3, undefined],
  ['decrypt', 3, undefined],
  ['sign', 3, undefined],
  ['verify', 4, undefined],
  ['digest', 2, undefined],
  ['generateKey', 3, 2],
  ['deriveKey', 5, 4],
  ['deriveBits', 2, undefined],
  ['importKey', 5, 4],
  ['exportKey', 2, undefined],
  ['wrapKey', 4, undefined],
  ['unwrapKey', 7, 6],
  ['getPublicKey', 2, 1],
  ['encapsulateBits', 2, undefined],
  ['encapsulateKey', 5, 4],
  ['decapsulateBits', 3, undefined],
  ['decapsulateKey', 6, 5],
];

interface KeyState {
  readonly id: number;
  readonly type: string;
  readonly extractable: boolean;
  readonly rawAlgorithm: unknown;
  readonly rawUsages: readonly string[];
  readonly algorithm: unknown;
  readonly usages: string[];
}

interface PendingOp {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly bytes: number;
}

export interface SubtleRuntimeHooks {
  readonly ref: () => void;
  readonly unref: () => void;
  readonly open: () => boolean;
}

function illegalConstructor(): TypeError {
  const err = new TypeErrorOf('Illegal constructor');
  defineProperty(err, 'code', {
    __proto__: null,
    value: 'ERR_ILLEGAL_CONSTRUCTOR',
    writable: true,
    enumerable: true,
    configurable: true,
  } as PropertyDescriptor);
  return err;
}

function invalidThis(expected: string): TypeError {
  const err = new TypeErrorOf(`Value of "this" must be of type ${expected}`);
  defineProperty(err, 'code', {
    __proto__: null,
    value: 'ERR_INVALID_THIS',
    writable: true,
    enumerable: true,
    configurable: true,
  } as PropertyDescriptor);
  return err;
}

function limitError(message: string): RangeError {
  const err = new RangeErrorOf(message);
  defineProperty(err, 'code', {
    __proto__: null,
    value: 'ERR_ISOLATE_HOST_SUBTLE_LIMIT',
    writable: true,
    enumerable: true,
    configurable: true,
  } as PropertyDescriptor);
  return err;
}

/** Deep-copy immutable algorithm metadata (plain objects, arrays, Uint8Array, primitives). */
function cloneAlgorithmMeta(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return v;
  try {
    if (reflectApply(taTag, v, []) === 'Uint8Array') {
      return reflectApply(uint8Slice, v, []) as Uint8Array;
    }
  } catch {
    // Not a TypedArray.
  }
  if (isArray(v)) {
    const out: unknown[] = [];
    for (let i = 0; i < v.length; i++) {
      defineProperty(out, i, {
        __proto__: null,
        value: cloneAlgorithmMeta(v[i]),
        writable: true,
        enumerable: true,
        configurable: true,
      } as PropertyDescriptor);
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  const keys = ownKeys(v);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (typeof k !== 'string') continue;
    defineProperty(out, k, {
      __proto__: null,
      value: cloneAlgorithmMeta((v as Record<string, unknown>)[k]),
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  }
  return out;
}

function cloneUsages(usages: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < usages.length; i++) {
    defineProperty(out, i, {
      __proto__: null,
      value: usages[i],
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  }
  return out;
}

function tryTag(v: unknown): string | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  try {
    return reflectApply(taTag, v, []) as string | undefined;
  } catch {
    return undefined;
  }
}

export function createWebCrypto(DOMExceptionCtor: DomExceptionCtor) {
  const cryptoInstances = new WeakSetOf<object>();
  const subtleInstances = new WeakSetOf<object>();
  const keyStates = new WeakMapOf<object, KeyState>();
  const handleRefs = new MapOf<number, number>();
  const pending = new MapOf<number, PendingOp>();
  let inFlight = 0;
  let inFlightBytes = 0;

  let runtime: SubtleRuntimeHooks = {
    ref: () => {},
    unref: () => {},
    open: () => true,
  };

  // Release host CryptoKey handle once every guest wrapper (including clones) is collected.
  const keyRegistry = new FinalizationRegistryOf<number>((id) => {
    const count = reflectApply(mapGet, handleRefs, [id]) as number | undefined;
    if (count === undefined) return;
    if (count > 1) {
      reflectApply(mapSet, handleRefs, [id, count - 1]);
      return;
    }
    reflectApply(mapDelete, handleRefs, [id]);
    try {
      bridge.subtleRelease(id);
    } catch {
      // Bridge closed or unavailable.
    }
  });

  function reconstructError(info: EncodedSubtleError): Error {
    if (info.kind === 'DOMException') {
      return new DOMExceptionCtor(info.message, info.name);
    }
    const Ctor =
      info.kind === 'TypeError' ? TypeErrorOf : info.kind === 'RangeError' ? RangeErrorOf : ErrorOf;
    const err = new Ctor(info.message);
    if (info.code !== undefined) {
      defineProperty(err, 'code', {
        __proto__: null,
        value: info.code,
        writable: true,
        enumerable: true,
        configurable: true,
      } as PropertyDescriptor);
    }
    return err;
  }

  function getKeyState(self: unknown): KeyState {
    const state =
      typeof self === 'object' && self !== null
        ? (reflectApply(weakMapGet, keyStates, [self]) as KeyState | undefined)
        : undefined;
    if (state === undefined) throw invalidThis('CryptoKey');
    return state;
  }

  function getKeyIdIfBrand(obj: object): number | undefined {
    const state = reflectApply(weakMapGet, keyStates, [obj]) as KeyState | undefined;
    return state?.id;
  }

  function bindKeyInstance(
    target: object,
    meta: EncodedCryptoKeyMeta,
    existingHandle: boolean,
  ): object {
    const prev = reflectApply(mapGet, handleRefs, [meta.id]) as number | undefined;
    if (existingHandle) {
      if (prev === undefined || prev < 1) {
        throw new ErrorOf('Unable to deserialize CryptoKey.');
      }
      reflectApply(mapSet, handleRefs, [meta.id, prev + 1]);
    } else {
      reflectApply(mapSet, handleRefs, [meta.id, (prev ?? 0) + 1]);
    }
    const state: KeyState = {
      id: meta.id,
      type: meta.type,
      extractable: meta.extractable,
      rawAlgorithm: cloneAlgorithmMeta(meta.algorithm),
      rawUsages: cloneUsages(meta.usages),
      algorithm: cloneAlgorithmMeta(meta.algorithm),
      usages: cloneUsages(meta.usages),
    };
    reflectApply(weakMapSet, keyStates, [target, state]);
    jsTransferable.markTransferMode(target, true, false);
    reflectApply(frRegister, keyRegistry, [target, meta.id]);
    return target;
  }

  // --- CryptoKey ---
  class CryptoKey {
    constructor() {
      throw illegalConstructor();
    }
    get type(): string {
      return getKeyState(this).type;
    }
    get extractable(): boolean {
      return getKeyState(this).extractable;
    }
    get algorithm(): unknown {
      return getKeyState(this).algorithm;
    }
    get usages(): string[] {
      return getKeyState(this).usages;
    }
    [jsTransferable.kClone](): { data: EncodedCryptoKeyMeta; deserializeInfo: string } {
      const state = getKeyState(this);
      return {
        data: {
          id: state.id,
          type: state.type,
          extractable: state.extractable,
          algorithm: cloneAlgorithmMeta(state.rawAlgorithm),
          usages: cloneUsages(state.rawUsages),
        },
        deserializeInfo: 'internal/crypto/keys:InternalCryptoKey',
      };
    }
    [jsTransferable.kDeserialize](data: EncodedCryptoKeyMeta): void {
      bindKeyInstance(this, data, true);
    }
  }
  const CryptoKeyPrototype = CryptoKey.prototype;
  for (const prop of ['type', 'extractable', 'algorithm', 'usages']) {
    defineProperty(CryptoKeyPrototype, prop, {
      __proto__: null,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  }
  defineProperty(CryptoKeyPrototype, Symbol.toStringTag, {
    __proto__: null,
    value: 'CryptoKey',
    writable: false,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);

  // Unexposed internal constructor for `structuredClone` deserialization (ADR-0625).
  function InternalCryptoKey(this: unknown): object {
    return create(CryptoKeyPrototype) as object;
  }
  InternalCryptoKey.prototype = CryptoKeyPrototype;

  function makeGuestCryptoKey(meta: EncodedCryptoKeyMeta): object {
    const key = create(CryptoKeyPrototype) as object;
    return bindKeyInstance(key, meta, false);
  }

  // --- SubtleCrypto ---
  class SubtleCrypto {
    constructor() {
      throw illegalConstructor();
    }
  }
  const supportsMethod = {
    supports(this: unknown, ...args: unknown[]): boolean {
      if (this !== SubtleCrypto) throw invalidThis('SubtleCrypto constructor');
      let bytes: Uint8Array;
      try {
        bytes = encodeSubtleArgs(args, undefined, MAX_SUBTLE_SUPPORTS_BYTES);
      } catch (error) {
        if (error instanceof SubtleCodecLimit) throw limitError(error.message);
        throw error;
      }
      const resBytes = bridge.subtleSupports(bytes);
      const res = decodeSupportsResult(resBytes);
      if (res.ok) return res.value;
      throw reconstructError(res.error);
    },
  }.supports;
  defineProperty(supportsMethod, 'length', {
    __proto__: null,
    value: 2,
    writable: false,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);
  defineProperty(SubtleCrypto, 'supports', {
    __proto__: null,
    value: supportsMethod,
    enumerable: true,
    writable: true,
    configurable: true,
  } as PropertyDescriptor);

  const SubtleCryptoPrototype = SubtleCrypto.prototype;
  defineProperty(SubtleCryptoPrototype, Symbol.toStringTag, {
    __proto__: null,
    value: 'SubtleCrypto',
    writable: false,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);

  function invokeSubtle(
    self: unknown,
    op: SubtleOp,
    keyUsageArgIndex: number | undefined,
    args: readonly unknown[],
  ): Promise<unknown> {
    if (
      typeof self !== 'object' ||
      self === null ||
      !(reflectApply(weakSetHas, subtleInstances, [self]) as boolean)
    ) {
      return reflectApply(promiseReject, PromiseOf, [
        invalidThis('SubtleCrypto'),
      ]) as Promise<unknown>;
    }
    let bytes: Uint8Array;
    try {
      bytes = encodeSubtleArgs(args, getKeyIdIfBrand, MAX_SUBTLE_BYTES, keyUsageArgIndex);
    } catch (error) {
      if (error instanceof SubtleCodecLimit) {
        return reflectApply(promiseReject, PromiseOf, [
          limitError(error.message),
        ]) as Promise<unknown>;
      }
      return reflectApply(promiseReject, PromiseOf, [error]) as Promise<unknown>;
    }
    const size = reflectApply(taByteLength, bytes, []) as number;
    if (inFlight >= MAX_SUBTLE_IN_FLIGHT) {
      return reflectApply(promiseReject, PromiseOf, [
        limitError(`SubtleCrypto in-flight limit (${MAX_SUBTLE_IN_FLIGHT}) exceeded`),
      ]) as Promise<unknown>;
    }
    if (inFlightBytes + size > MAX_SUBTLE_BYTES) {
      return reflectApply(promiseReject, PromiseOf, [
        limitError(`SubtleCrypto in-flight bytes would exceed ${MAX_SUBTLE_BYTES}`),
      ]) as Promise<unknown>;
    }

    let entry: PendingOp | undefined;
    const promise = new PromiseOf<unknown>((resolve, reject) => {
      entry = { resolve, reject, bytes: size };
    });
    if (!runtime.open()) return promise;

    let id: number;
    try {
      id = bridge.subtleStart(op, bytes);
    } catch (error) {
      const msg =
        typeof error === 'object' && error !== null && typeof (error as Error).message === 'string'
          ? (error as Error).message
          : 'SubtleCrypto operation refused';
      if (
        reflectApply(stringStartsWith, msg, [
          'isolate-host bridge: subtleStart: in-flight',
        ]) as boolean
      ) {
        return reflectApply(promiseReject, PromiseOf, [limitError(msg)]) as Promise<unknown>;
      }
      return reflectApply(promiseReject, PromiseOf, [new TypeErrorOf(msg)]) as Promise<unknown>;
    }
    if (id === 0) return promise;

    reflectApply(mapSet, pending, [id, entry]);
    inFlight++;
    inFlightBytes += size;
    runtime.ref();
    return promise;
  }

  for (let i = 0; i < OP_SPECS.length; i++) {
    const [op, arity, keyUsageArgIndex] = OP_SPECS[i] as readonly [
      SubtleOp,
      number,
      number | undefined,
    ];
    const method = {
      [op](this: unknown, ...args: unknown[]): Promise<unknown> {
        return invokeSubtle(this, op, keyUsageArgIndex, args);
      },
    }[op];
    defineProperty(method, 'length', {
      __proto__: null,
      value: arity,
      writable: false,
      enumerable: false,
      configurable: true,
    } as PropertyDescriptor);
    defineProperty(SubtleCryptoPrototype, op, {
      __proto__: null,
      value: method,
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  }

  const subtle = create(SubtleCryptoPrototype) as object;
  reflectApply(weakSetAdd, subtleInstances, [subtle]);

  // --- Crypto ---
  function assertCryptoThis(self: unknown): void {
    if (
      typeof self !== 'object' ||
      self === null ||
      !(reflectApply(weakSetHas, cryptoInstances, [self]) as boolean)
    ) {
      throw invalidThis('Crypto');
    }
  }

  function rawRandomUUID(): string {
    const b = bridge.random(16);
    b[6] = ((b[6] as number) & 0x0f) | 0x40;
    b[8] = ((b[8] as number) & 0x3f) | 0x80;
    let hex = '';
    for (let i = 0; i < 16; i++) {
      const part = reflectApply(numberToString, b[i] as number, [16]) as string;
      hex += reflectApply(stringPadStart, part, [2, '0']) as string;
    }
    return `${reflectApply(stringSlice, hex, [0, 8]) as string}-${reflectApply(stringSlice, hex, [8, 12]) as string}-${reflectApply(stringSlice, hex, [12, 16]) as string}-${reflectApply(stringSlice, hex, [16, 20]) as string}-${reflectApply(stringSlice, hex, [20]) as string}`;
  }

  class Crypto {
    constructor() {
      throw illegalConstructor();
    }
    get subtle(): object {
      assertCryptoThis(this);
      return subtle;
    }
    getRandomValues<T extends ArrayBufferView>(array: T): T {
      assertCryptoThis(this);
      const tag = tryTag(array);
      if (tag === undefined || !hasOwn(INTEGER_TAGS, tag)) {
        throw new DOMExceptionCtor(
          'The data argument must be an integer-type TypedArray',
          'TypeMismatchError',
        );
      }
      const len = reflectApply(taByteLength, array, []) as number;
      if (len > 65536) {
        throw new DOMExceptionCtor(
          `The ArrayBufferView's byte length (${len}) exceeds the number of bytes of entropy available via this API (65536)`,
          'QuotaExceededError',
        );
      }
      const buf = reflectApply(taBuffer, array, []) as ArrayBuffer;
      const off = reflectApply(taByteOffset, array, []) as number;
      const target = new Uint8ArrayOf(buf, off, len);
      reflectApply(uint8Set, target, [bridge.random(len)]);
      return array;
    }
    randomUUID(): string {
      assertCryptoThis(this);
      return rawRandomUUID();
    }
  }
  const CryptoPrototype = Crypto.prototype;
  for (const prop of ['subtle', 'getRandomValues', 'randomUUID']) {
    defineProperty(CryptoPrototype, prop, {
      __proto__: null,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  }
  defineProperty(CryptoPrototype, Symbol.toStringTag, {
    __proto__: null,
    value: 'Crypto',
    writable: false,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);

  const webcrypto = create(CryptoPrototype) as object;
  reflectApply(weakSetAdd, cryptoInstances, [webcrypto]);

  function bindSubtleRuntime(hooks: SubtleRuntimeHooks): void {
    runtime = hooks;
  }

  function settleSubtleCall(id: number, ok: boolean, bytes: Uint8Array): void {
    const entry = reflectApply(mapGet, pending, [id]) as PendingOp | undefined;
    if (entry === undefined) return;
    reflectApply(mapDelete, pending, [id]);
    inFlight--;
    inFlightBytes -= entry.bytes;
    runtime.unref();
    if (ok) {
      try {
        entry.resolve(decodeSubtleValue(bytes, makeGuestCryptoKey, MAX_SUBTLE_BYTES));
      } catch (error) {
        entry.reject(error);
      }
      return;
    }
    try {
      entry.reject(reconstructError(decodeSubtleError(bytes)));
    } catch (error) {
      entry.reject(error);
    }
  }

  return {
    Crypto,
    SubtleCrypto,
    CryptoKey,
    InternalCryptoKey,
    webcrypto,
    subtle,
    guestRandomUUID: rawRandomUUID,
    bindSubtleRuntime,
    settleSubtleCall,
  };
}
