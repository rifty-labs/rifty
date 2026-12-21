/**
 * Guest-side WebCrypto (`Crypto`, `SubtleCrypto`, `CryptoKey`, `globalThis.crypto`) backed by
 * Node v24's real `webcrypto.subtle` across `host-bridge.ts` (ADR-0625).
 *
 * Uses load-captured primordials on every internal lookup so guest prototype tampering cannot
 * forge handles, bypass brand checks, or corrupt bridge frames. Excess concurrent ops queue in
 * a guest-side FIFO (charged to the guest isolate's heap limit) and dispatch 1 active host op
 * at a time so one guest cannot starve concurrent neighbours on a shared worker.
 */
import {
  type EncodedCryptoKeyMeta,
  type EncodedSubtleError,
  MAX_SUBTLE_BYTES,
  MAX_SUBTLE_SUPPORTS_BYTES,
  SUBTLE_OPS,
  type SubtleOp,
  decodeSubtleError,
  decodeSubtleValue,
  decodeSupportsResult,
  encodeSubtleArgs,
  isSubtleCodecLimit,
} from '../subtle-codec.ts';
import { bridge } from './host-bridge.ts';
import { jsTransferable } from './node-internal.ts';
import {
  OP_ARITY,
  bindWebIdlDomException,
  prepareSubtleArgs,
  prepareSupportsArgs,
} from './web-crypto-webidl.ts';

type Fn = (...args: never[]) => unknown;
type DomExceptionCtor = new (
  message?: string,
  options?: string | { readonly name?: string; readonly cause?: unknown },
) => Error;

// Wire framing allowance above MAX_SUBTLE_BYTES so an exact 32 MiB ArrayBuffer/input fits.
const MAX_WIRE_BYTES = MAX_SUBTLE_BYTES + 64 * 1024;

// Primordials captured before any guest code runs.
const { apply: reflectApply, ownKeys } = Reflect;
const { create, defineProperty, getOwnPropertyDescriptor, getPrototypeOf, hasOwn } = Object;
const { isArray } = Array;
const ErrorOf = Error;
const TypeErrorOf = TypeError;
const RangeErrorOf = RangeError;
const PromiseOf = Promise;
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
const weakSetDelete = WeakSet.prototype.delete as Fn;
const frRegister = FinalizationRegistry.prototype.register as Fn;
const TypedArrayProto = getPrototypeOf(Uint8Array.prototype) as object;
const taTag = getOwnPropertyDescriptor(TypedArrayProto, Symbol.toStringTag)?.get as Fn;
const taBuffer = getOwnPropertyDescriptor(TypedArrayProto, 'buffer')?.get as Fn;
const taByteOffset = getOwnPropertyDescriptor(TypedArrayProto, 'byteOffset')?.get as Fn;
const taByteLength = getOwnPropertyDescriptor(TypedArrayProto, 'byteLength')?.get as Fn;
const uint8Set = Uint8Array.prototype.set as Fn;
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

interface KeyState {
  readonly id: number;
  readonly type: string;
  readonly extractable: boolean;
  readonly rawAlgorithm: unknown;
  readonly rawUsages: readonly string[];
  readonly algorithm: unknown;
  readonly usages: string[];
}

interface QueuedOp {
  readonly op: SubtleOp;
  readonly bytes: Uint8Array;
  /** Strong refs to every guest `CryptoKey` encoded in `bytes` until dispatched (prevents GC release while queued). */
  retainedKeys?: object[];
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
}

export interface SubtleRuntimeHooks {
  readonly ref: () => void;
  readonly unref: () => void;
  readonly open: () => boolean;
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

function illegalConstructor(): TypeError {
  const err = new TypeErrorOf('Illegal constructor');
  defineData(err, 'code', 'ERR_ILLEGAL_CONSTRUCTOR');
  return err;
}

function invalidThis(expected: string): TypeError {
  const err = new TypeErrorOf(`Value of "this" must be of type ${expected}`);
  defineData(err, 'code', 'ERR_INVALID_THIS');
  return err;
}

function limitError(message: string): RangeError {
  const err = new RangeErrorOf(message);
  defineData(err, 'code', 'ERR_ISOLATE_HOST_SUBTLE_LIMIT');
  return err;
}

/** Deep-copy immutable algorithm metadata (plain objects, arrays, Uint8Array, primitives). */
function cloneAlgorithmMeta(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return v;
  if (reflectApply(taTag, v, []) === 'Uint8Array') {
    const len = reflectApply(taByteLength, v, []) as number;
    const out = new Uint8ArrayOf(len);
    if (len > 0) {
      const buf = reflectApply(taBuffer, v, []) as ArrayBuffer;
      const off = reflectApply(taByteOffset, v, []) as number;
      reflectApply(uint8Set, out, [new Uint8ArrayOf(buf, off, len)]);
    }
    return out;
  }
  if (isArray(v)) {
    const out: unknown[] = [];
    for (let i = 0; i < v.length; i++) defineData(out, i, cloneAlgorithmMeta(v[i]));
    return out;
  }
  const out: Record<string, unknown> = {};
  const keys = ownKeys(v);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (typeof k !== 'string') continue;
    defineData(out, k, cloneAlgorithmMeta((v as Record<string, unknown>)[k]));
  }
  return out;
}

function cloneUsages(usages: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < usages.length; i++) defineData(out, i, usages[i]);
  return out;
}

export function createWebCrypto(DOMExceptionCtor: DomExceptionCtor) {
  bindWebIdlDomException(DOMExceptionCtor);
  const cryptoInstances = new WeakSetOf<object>();
  const subtleInstances = new WeakSetOf<object>();
  const keyStates = new WeakMapOf<object, KeyState>();
  const pendingDeserializeShells = new WeakSetOf<object>();
  const handleRefs = new MapOf<number, number>();
  const activeOps = new MapOf<number, QueuedOp>();
  const queue: QueuedOp[] = [];
  let queueHead = 0;
  let activeCount = 0;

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
    const cause = info.cause !== undefined ? reconstructError(info.cause) : undefined;
    if (info.kind === 'DOMException') {
      return cause !== undefined
        ? new DOMExceptionCtor(info.message, { name: info.name, cause })
        : new DOMExceptionCtor(info.message, info.name);
    }
    const Ctor =
      info.kind === 'TypeError' ? TypeErrorOf : info.kind === 'RangeError' ? RangeErrorOf : ErrorOf;
    const err = new Ctor(info.message);
    if (info.kind === 'Error' && info.name !== 'Error') {
      defineProperty(err, 'name', {
        __proto__: null,
        value: info.name,
        writable: true,
        enumerable: false,
        configurable: true,
      } as PropertyDescriptor);
    }
    if (info.code !== undefined) defineData(err, 'code', info.code);
    if (cause !== undefined) {
      defineProperty(err, 'cause', {
        __proto__: null,
        value: cause,
        writable: true,
        enumerable: false,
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
    if (existingHandle && (prev === undefined || prev < 1)) {
      throw new ErrorOf('Unable to deserialize CryptoKey.');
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
    // Increment handleRefs ONLY after cloning, state binding, and FR registration succeed.
    reflectApply(mapSet, handleRefs, [meta.id, (prev ?? 0) + 1]);
    return target;
  }

  // --- CryptoKey (Node v24: instance -> InternalCryptoKey.prototype -> CryptoKey.prototype) ---
  // Internal class name avoids bundler renaming (`CryptoKey2`); `.name` is set to `'CryptoKey'`.
  class GuestCryptoKey {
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
  }
  defineProperty(GuestCryptoKey, 'name', {
    __proto__: null,
    value: 'CryptoKey',
    writable: false,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);
  const CryptoKeyPrototype = GuestCryptoKey.prototype;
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

  // Node's internal prototype carries `kClone`/`kDeserialize`, keeping them off `CryptoKey.prototype`.
  const InternalCryptoKeyPrototype = create(CryptoKeyPrototype) as Record<PropertyKey, unknown>;
  defineProperty(InternalCryptoKeyPrototype, 'constructor', {
    __proto__: null,
    value: GuestCryptoKey,
    writable: true,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);
  defineProperty(InternalCryptoKeyPrototype, jsTransferable.kClone, {
    __proto__: null,
    value(this: unknown): { data: EncodedCryptoKeyMeta; deserializeInfo: string } {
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
    },
    writable: true,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);
  defineProperty(InternalCryptoKeyPrototype, jsTransferable.kDeserialize, {
    __proto__: null,
    value(this: unknown, data: unknown): void {
      if (
        typeof this !== 'object' ||
        this === null ||
        !(reflectApply(weakSetHas, pendingDeserializeShells, [this]) as boolean)
      ) {
        throw new ErrorOf('Unable to deserialize CryptoKey.');
      }
      reflectApply(weakSetDelete, pendingDeserializeShells, [this]);
      if (typeof data !== 'object' || data === null) {
        throw new ErrorOf('Unable to deserialize CryptoKey.');
      }
      const meta = data as Partial<EncodedCryptoKeyMeta>;
      if (
        typeof meta.id !== 'number' ||
        typeof meta.type !== 'string' ||
        typeof meta.extractable !== 'boolean' ||
        !isArray(meta.usages)
      ) {
        throw new ErrorOf('Unable to deserialize CryptoKey.');
      }
      bindKeyInstance(this, meta as EncodedCryptoKeyMeta, true);
    },
    writable: true,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);

  // Unexposed internal constructor for `structuredClone` deserialization (ADR-0625).
  function GuestInternalCryptoKey(this: unknown): object {
    const shell = create(InternalCryptoKeyPrototype) as object;
    reflectApply(weakSetAdd, pendingDeserializeShells, [shell]);
    return shell;
  }
  GuestInternalCryptoKey.prototype = InternalCryptoKeyPrototype;

  function makeGuestCryptoKey(meta: EncodedCryptoKeyMeta): object {
    const key = create(InternalCryptoKeyPrototype) as object;
    return bindKeyInstance(key, meta, false);
  }

  // --- SubtleCrypto ---
  class GuestSubtleCrypto {
    constructor() {
      throw illegalConstructor();
    }
  }
  defineProperty(GuestSubtleCrypto, 'name', {
    __proto__: null,
    value: 'SubtleCrypto',
    writable: false,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);
  const supportsMethod = {
    supports(this: unknown, ...args: unknown[]): boolean {
      if (this !== GuestSubtleCrypto) throw invalidThis('SubtleCrypto constructor');
      let bytes: Uint8Array;
      try {
        const prepared = prepareSupportsArgs(args, getKeyIdIfBrand);
        if (prepared === null) return false;
        bytes = encodeSubtleArgs(prepared, getKeyIdIfBrand, MAX_SUBTLE_SUPPORTS_BYTES);
      } catch (error) {
        if (isSubtleCodecLimit(error)) throw limitError(error.message);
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
  defineProperty(GuestSubtleCrypto, 'supports', {
    __proto__: null,
    value: supportsMethod,
    enumerable: true,
    writable: true,
    configurable: true,
  } as PropertyDescriptor);

  const SubtleCryptoPrototype = GuestSubtleCrypto.prototype;
  defineProperty(SubtleCryptoPrototype, Symbol.toStringTag, {
    __proto__: null,
    value: 'SubtleCrypto',
    writable: false,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);

  function compactQueueIfNeeded(): void {
    if (queueHead === queue.length) {
      queue.length = 0;
      queueHead = 0;
    } else if (queueHead >= 1024 && queueHead * 2 >= queue.length) {
      const rem = queue.length - queueHead;
      for (let i = 0; i < rem; i++) defineData(queue, i, queue[queueHead + i]);
      queue.length = rem;
      queueHead = 0;
    }
  }

  function dispatchNext(): void {
    while (activeCount === 0 && queueHead < queue.length) {
      const next = queue[queueHead] as QueuedOp;
      defineData(queue, queueHead, undefined);
      queueHead++;
      compactQueueIfNeeded();
      if (!runtime.open()) {
        next.retainedKeys = undefined;
        runtime.unref();
        continue;
      }
      let id: number;
      try {
        id = bridge.subtleStart(next.op, next.bytes);
      } catch (error) {
        next.retainedKeys = undefined;
        runtime.unref();
        const msg =
          typeof error === 'object' &&
          error !== null &&
          typeof (error as Error).message === 'string'
            ? (error as Error).message
            : 'SubtleCrypto operation refused';
        if (
          reflectApply(stringStartsWith, msg, [
            'isolate-host bridge: subtleStart: in-flight',
          ]) as boolean
        ) {
          next.reject(limitError(msg));
        } else {
          next.reject(new TypeErrorOf(msg));
        }
        continue;
      }
      // Host decoded & resolved key handles synchronously in subtleStart; guest refs can now release.
      next.retainedKeys = undefined;
      if (id === 0) {
        runtime.unref();
        continue;
      }
      activeCount++;
      reflectApply(mapSet, activeOps, [id, next]);
    }
  }

  function invokeSubtle(self: unknown, op: SubtleOp, args: readonly unknown[]): Promise<unknown> {
    if (
      typeof self !== 'object' ||
      self === null ||
      !(reflectApply(weakSetHas, subtleInstances, [self]) as boolean)
    ) {
      throw invalidThis('SubtleCrypto');
    }
    const retainedKeys: object[] = [];
    const retainKeyId = (obj: object): number | undefined => {
      const id = getKeyIdIfBrand(obj);
      if (id !== undefined) defineData(retainedKeys, retainedKeys.length, obj);
      return id;
    };
    let bytes: Uint8Array;
    try {
      const prepared = prepareSubtleArgs(op, args, getKeyIdIfBrand);
      bytes = encodeSubtleArgs(prepared, retainKeyId, MAX_WIRE_BYTES);
    } catch (error) {
      if (isSubtleCodecLimit(error)) throw limitError(error.message);
      throw error;
    }
    // Single-op payload cap (exact 32 MiB binary payload allowed; > 32 MiB + framing refused).
    const wireLen = reflectApply(taByteLength, bytes, []) as number;
    if (wireLen > MAX_WIRE_BYTES) {
      throw limitError(`SubtleCrypto payload exceeds ${MAX_SUBTLE_BYTES} bytes`);
    }

    let resolveFn!: (value: unknown) => void;
    let rejectFn!: (reason: unknown) => void;
    const promise = new PromiseOf<unknown>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    // Pin `.constructor = PromiseOf` so `await` uses V8's fast path even if Promise.prototype.then/constructor is tampered.
    defineProperty(promise, 'constructor', {
      __proto__: null,
      value: PromiseOf,
      writable: true,
      enumerable: false,
      configurable: true,
    } as PropertyDescriptor);

    if (!runtime.open()) return promise;

    defineData(queue, queue.length, {
      op,
      bytes,
      retainedKeys: retainedKeys.length > 0 ? retainedKeys : undefined,
      resolve: resolveFn,
      reject: rejectFn,
    });
    runtime.ref();
    dispatchNext();
    return promise;
  }

  for (let i = 0; i < SUBTLE_OPS.length; i++) {
    const op = SUBTLE_OPS[i] as SubtleOp;
    const arity = OP_ARITY[op];
    // Genuine AsyncFunction (matches Node's `subtle.digest.constructor.name === 'AsyncFunction'`).
    const method = {
      async [op](this: unknown, ...args: unknown[]): Promise<unknown> {
        return await invokeSubtle(this, op, args);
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

  class GuestCrypto {
    constructor() {
      throw illegalConstructor();
    }
    get subtle(): object {
      assertCryptoThis(this);
      return subtle;
    }
    getRandomValues<T extends ArrayBufferView>(...args: unknown[]): T {
      assertCryptoThis(this);
      if (args.length === 0) {
        const err = new TypeErrorOf(
          "Failed to execute 'getRandomValues' on 'Crypto': 1 argument required, but only 0 present.",
        );
        defineData(err, 'code', 'ERR_MISSING_ARGS');
        throw err;
      }
      const array = args[0] as T;
      const tag =
        typeof array === 'object' && array !== null
          ? (reflectApply(taTag, array, []) as string | undefined)
          : undefined;
      if (tag === undefined || !hasOwn(INTEGER_TAGS, tag)) {
        throw new DOMExceptionCtor(
          'The data argument must be an integer-type TypedArray',
          'TypeMismatchError',
        );
      }
      const len = reflectApply(taByteLength, array, []) as number;
      if (len > 65536) {
        throw new DOMExceptionCtor(
          'The requested length exceeds 65,536 bytes',
          'QuotaExceededError',
        );
      }
      // Detached TypedArrays have byteLength 0 and return unchanged in Node.
      if (len === 0) return array;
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
  defineProperty(GuestCrypto, 'name', {
    __proto__: null,
    value: 'Crypto',
    writable: false,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);
  const CryptoPrototype = GuestCrypto.prototype;
  defineProperty(CryptoPrototype.getRandomValues, 'length', {
    __proto__: null,
    value: 1,
    writable: false,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);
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
    const entry = reflectApply(mapGet, activeOps, [id]) as QueuedOp | undefined;
    if (entry === undefined) return;
    reflectApply(mapDelete, activeOps, [id]);
    activeCount--;
    runtime.unref();
    // Pump next queued op before running user callbacks so a throw cannot stall the queue.
    dispatchNext();
    if (ok) {
      try {
        entry.resolve(decodeSubtleValue(bytes, makeGuestCryptoKey, MAX_WIRE_BYTES));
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
    Crypto: GuestCrypto,
    SubtleCrypto: GuestSubtleCrypto,
    CryptoKey: GuestCryptoKey,
    InternalCryptoKey: GuestInternalCryptoKey,
    webcrypto,
    subtle,
    guestRandomUUID: rawRandomUUID,
    bindSubtleRuntime,
    settleSubtleCall,
  };
}
