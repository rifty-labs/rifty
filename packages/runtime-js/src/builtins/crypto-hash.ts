/**
 * `node:crypto`'s `Hash`, `Hmac` and `hash()`, after Node v24.16.0's `lib/internal/crypto/hash.js`:
 * streams that become one when used as one. sha1, sha256, md5, sha384, sha512 by their plain names
 * run on cores here, on every host and without the asset; every other name and option is the asset's,
 * and `NotImplementedError` where it cannot be read.
 */
import { NotImplementedError, Transform, unpooledCopy, unpooledFromString } from '@riftydev/io';
import { invalidArgTypeMessage } from '../internal/node-received.ts';
import { viewBytes } from '../node-crypto/bytes.ts';
import { nodeCryptoAvailable } from '../node-crypto/load.ts';
import { Buffer } from './buffer.ts';
import { type Hasher, Md5, Sha1, Sha256 } from './crypto-hash-cores.ts';
import { call, secretKeyBytes } from './crypto-keys.ts';
import { Sha512 } from './crypto-sha512.ts';
import { publicNodeProcess } from './process-public.ts';
import { isAnyArrayBuffer } from './view-bytes.ts';

type Encoding = Parameters<Buffer['toString']>[0];
interface Options {
  readonly outputLength?: number;
  readonly encoding?: string;
}

const CORES: Readonly<Record<string, () => Hasher>> = {
  __proto__: null as never,
  sha1: () => new Sha1(),
  sha256: () => new Sha256(),
  md5: () => new Md5(),
  sha384: () => new Sha512(48),
  sha512: () => new Sha512(64),
};
const SIZES: Readonly<Record<string, number>> = { sha1: 20, sha256: 32, md5: 16, sha384: 48 };

const coded = <E extends Error>(error: E, code: string): E => Object.assign(error, { code });
const invalidType = (name: string, expected: string[], value: unknown): TypeError =>
  coded(new TypeError(invalidArgTypeMessage(name, expected, value)), 'ERR_INVALID_ARG_TYPE');

/** Node (OpenSSL): case-insensitive, cut at NUL, trailing spaces ignored. */
const plainName = (algorithm: string): string =>
  algorithm.split('\0', 1)[0]!.replace(/ +$/, '').toLowerCase();

/** Any `ArrayBufferView`'s bytes, or a string's by Node's codecs (unknown encoding = utf8). */
function dataBytes(data: unknown, encoding: unknown, name = 'data'): Uint8Array {
  let bytes: Uint8Array;
  if (typeof data === 'string') {
    const enc = typeof encoding === 'string' && Buffer.isEncoding(encoding) ? encoding : 'utf8';
    if (enc.toLowerCase() === 'hex' && data.length % 2 !== 0)
      throw coded(
        new TypeError(
          `The argument 'encoding' is invalid for data of length ${data.length}. Received '${enc}'`,
        ),
        'ERR_INVALID_ARG_VALUE',
      );
    bytes = unpooledFromString(data, enc); // Node: native (an HMAC string key: pooled)
  } else if (ArrayBuffer.isView(data)) {
    bytes = viewBytes(data);
  } else throw invalidType(name, ['string', 'Buffer', 'TypedArray', 'DataView'], data);
  if (bytes.length > 2 ** 31 - 1)
    throw coded(new RangeError('data is too long'), 'ERR_OUT_OF_RANGE');
  return bytes;
}

/** Node's digest output: a string for a Buffer encoding, else the bytes, unpooled. */
const encodeDigest = (bytes: Uint8Array, encoding: string): Buffer | string => {
  const buf = unpooledCopy(bytes); // the program's own: the handle keeps its digest
  return Buffer.isEncoding(encoding) ? buf.toString(encoding as Encoding) : buf;
};

/** What Node's native `Hash` and `Hmac` are to its JS. */
export interface Handle {
  /** `false`: the digest is out already. */
  update(bytes: Uint8Array): boolean;
  digest(): Uint8Array;
  copy(options?: Options): Handle;
}

/** Independent copy of a hash core: its typed-array state duplicated. */
function cloneState<T extends object>(core: T): T {
  const copy = Object.create(Object.getPrototypeOf(core)) as Record<string, unknown>;
  for (const [k, v] of Object.entries(core))
    copy[k] =
      v instanceof Uint32Array || v instanceof Int32Array || v instanceof Uint8Array
        ? v.slice()
        : v;
  return copy as T;
}

/** A copy of a context whose digest is out: OpenSSL lets it take and give nothing. */
const SPENT: Handle = {
  update: () => false,
  digest() {
    const library = 'digital envelope routines';
    const error = new Error(`error:030000BC:${library}::final error`);
    throw coded(
      Object.assign(error, { library, reason: 'final error' }),
      'ERR_OSSL_EVP_FINAL_ERROR',
    );
  },
  copy: () => SPENT,
};
/** A digest is kept: a stream's end takes it, and `digest()` may ask again. */
function handleOf(core: Hasher, copy: (options?: Options) => Handle): Handle {
  let digest: Uint8Array | undefined;
  return {
    update(bytes) {
      if (digest !== undefined) return false;
      core.update(bytes);
      return true;
    },
    digest() {
      digest ??= core.digest();
      return digest;
    },
    copy: (options) => (digest === undefined ? copy(options) : SPENT),
  };
}
/** `undefined`: the asset's. */
const coreOf = (name: string, options: Options | undefined): (() => Hasher) | undefined => {
  const length = options?.outputLength;
  return length === undefined || length === (SIZES[name] ?? 64) ? CORES[name] : undefined;
};
const coreHandle = (name: string, core: Hasher): Handle =>
  handleOf(core, (options) =>
    coreOf(name, options) ? coreHandle(name, cloneState(core)) : hashHandle(name, options),
  );
type AssetHash = Hasher & { copy(options?: Options): AssetHash };
const assetHandle = (hash: AssetHash): Handle =>
  handleOf(hash, (options) => assetHandle(hash.copy(options)));

function hashHandle(algorithm: string, options: Options | undefined): Handle {
  const name = plainName(algorithm);
  const core = coreOf(name, options);
  if (core !== undefined) return coreHandle(name, core());
  if (!nodeCryptoAvailable) throw new NotImplementedError(`crypto.createHash('${name}')`);
  return assetHandle(call('createHash', [algorithm, options]) as AssetHash);
}

function hmacKeyBytes(key: unknown, encoding: string | undefined): Uint8Array {
  if (typeof key === 'string')
    return Buffer.from(key, (encoding === 'buffer' ? 'utf8' : encoding) as Encoding);
  const secret = secretKeyBytes(key);
  if (secret !== undefined) return secret;
  if (ArrayBuffer.isView(key) || isAnyArrayBuffer(key)) return viewBytes(key as ArrayBuffer);
  if (typeof CryptoKey === 'function' && key instanceof CryptoKey)
    throw new NotImplementedError('crypto.createHmac(CryptoKey)');
  const kinds = ['ArrayBuffer', 'Buffer', 'TypedArray', 'DataView', 'KeyObject', 'CryptoKey'];
  throw invalidType('key', ['string', ...kinds], key);
}

/** RFC 2104 over a core. */
class HmacCore implements Hasher {
  private readonly inner: Hasher;
  private readonly outer: Hasher;
  constructor(core: () => Hasher, blockSize: number, key: Uint8Array) {
    this.inner = core();
    this.outer = core();
    let bytes = key;
    if (bytes.length > blockSize) {
      const long = core();
      long.update(bytes);
      bytes = long.digest();
    }
    const pad = new Uint8Array(blockSize);
    pad.set(bytes);
    this.inner.update(pad.map((byte) => byte ^ 0x36));
    this.outer.update(pad.map((byte) => byte ^ 0x5c));
  }
  update(bytes: Uint8Array): void {
    this.inner.update(bytes);
  }
  digest(): Uint8Array {
    this.outer.update(this.inner.digest());
    return this.outer.digest();
  }
}

function hmacHandle(algorithm: string, key: unknown, encoding: string | undefined): Handle {
  const bytes = hmacKeyBytes(key, encoding);
  const name = plainName(algorithm);
  const core = CORES[name];
  if (core === undefined && !nodeCryptoAvailable)
    throw new NotImplementedError(`crypto.createHmac('${name}')`);
  const blockSize = name === 'sha512' || name === 'sha384' ? 128 : 64;
  const handle = handleOf(
    core === undefined
      ? (call('createHmac', [algorithm, bytes]) as Hasher)
      : new HmacCore(core, blockSize, bytes),
    () => handle,
  );
  let taken = false;
  return {
    ...handle,
    // OpenSSL's HMAC context is gone with its digest.
    digest() {
      if (taken) return new Uint8Array(0);
      taken = true;
      return handle.digest();
    },
  };
}

const kHandle = Symbol('kHandle');
const kState = Symbol('kState');
const kFinalized = Symbol('kFinalized');
interface Stream extends Transform {
  _options: unknown;
  [kHandle]: Handle;
  [kState]: { [kFinalized]: boolean };
}

/** Node's `internal/streams/lazy_transform`: a `Transform` from the first read of its state on. */
function LazyTransform(this: Stream, options: unknown): void {
  this._options = options;
}
const { setPrototypeOf } = Object;
/** At the first `require('crypto')`: the isolate guest's `Transform` comes after this module loads. */
export function bindHashStreams(): void {
  setPrototypeOf(LazyTransform.prototype, Transform.prototype);
  setPrototypeOf(LazyTransform, Transform);
}
for (const name of ['_readableState', '_writableState'] as const)
  Object.defineProperty(LazyTransform.prototype, name, {
    get(this: Stream) {
      const construct = Transform as unknown as (this: unknown, options: unknown) => void;
      construct.call(this, this._options);
      (this._writableState as unknown as { decodeStrings: boolean }).decodeStrings = false;
      return (this as unknown as Record<string, unknown>)[name];
    },
    set(value: unknown) {
      const own = { value, enumerable: true, configurable: true, writable: true };
      Object.defineProperty(this, name, own);
    },
    configurable: true,
    enumerable: true,
  });

const start = (self: Stream, handle: Handle, options: unknown): void => {
  self[kHandle] = handle;
  self[kState] = { [kFinalized]: false };
  LazyTransform.call(self, options);
};
const finalized = (): Error =>
  coded(new Error('Digest already called'), 'ERR_CRYPTO_HASH_FINALIZED');

const isObject = (value: unknown): value is Options => typeof value === 'object' && value !== null;

export interface Hash extends Stream {
  update(data: string | ArrayBufferView, inputEncoding?: string): this;
  digest(): Buffer;
  digest(encoding: string): string;
  copy(options?: Options): Hash;
}
type HashClass = (new (
  algorithm: unknown,
  options?: unknown,
) => Hash) & {
  prototype: Hash;
};
function HashOf(this: Stream, algorithm: unknown, options?: unknown): unknown {
  if (new.target === undefined) return new (HashOf as unknown as HashClass)(algorithm, options);
  if (typeof algorithm !== 'string') throw invalidType('algorithm', ['string'], algorithm);
  const settings = isObject(options) ? options : undefined;
  start(this, hashHandle(algorithm, settings), options);
}
export interface Hmac extends Stream {
  update(data: string | ArrayBufferView, inputEncoding?: string): this;
  digest(): Buffer;
  digest(encoding: string): string;
}
type HmacClass = (new (
  algorithm: unknown,
  key: unknown,
  options?: unknown,
) => Hmac) & {
  prototype: Hmac;
};
function HmacOf(this: Stream, algorithm: unknown, key: unknown, options?: unknown): unknown {
  if (!(this instanceof HmacOf))
    return new (HmacOf as unknown as HmacClass)(algorithm, key, options);
  if (typeof algorithm !== 'string') throw invalidType('hmac', ['string'], algorithm);
  const encoding = isObject(options) ? (options.encoding ?? undefined) : undefined;
  if (encoding !== undefined && typeof encoding !== 'string')
    throw invalidType('options.encoding', ['string'], encoding);
  start(this, hmacHandle(algorithm, key, encoding), options);
  return undefined;
}
/** Callable without `new`, as Node's; under its name for `inspect` and `constructor.name`. */
export const Hash = Object.defineProperty(HashOf, 'name', {
  value: 'Hash',
}) as unknown as HashClass;
export const Hmac = Object.defineProperty(HmacOf, 'name', {
  value: 'Hmac',
}) as unknown as HmacClass;

const update = function update(this: Stream, data: unknown, encoding: unknown): Stream {
  if (this[kState][kFinalized]) throw finalized();
  if (!this[kHandle].update(dataBytes(data, encoding)))
    throw coded(new Error('Hash update failed'), 'ERR_CRYPTO_HASH_UPDATE_FAILED');
  return this;
};
const shared = {
  update,
  _transform: function _transform(
    this: Stream,
    chunk: unknown,
    encoding: unknown,
    callback: () => void,
  ): void {
    this[kHandle].update(dataBytes(chunk, encoding));
    callback();
  },
  _flush: function _flush(this: Stream, callback: () => void): void {
    this.push(unpooledCopy(this[kHandle].digest())); // `digest()` may follow
    callback();
  },
};
for (const cls of [Hash, Hmac]) {
  Object.setPrototypeOf(cls.prototype, LazyTransform.prototype);
  Object.setPrototypeOf(cls, LazyTransform);
}
Object.assign(Hash.prototype, {
  copy: function copy(this: Stream, options?: Options): Hash {
    if (this[kState][kFinalized]) throw finalized();
    const copied = Object.create(Hash.prototype) as Hash;
    start(copied, this[kHandle].copy(options), options);
    return copied;
  },
  _transform: shared._transform,
  _flush: shared._flush,
  update: shared.update,
  digest: function digest(this: Stream, encoding: unknown): Buffer | string {
    if (this[kState][kFinalized]) throw finalized();
    const enc = encoding ? `${encoding}` : '';
    const digest = encodeDigest(this[kHandle].digest(), enc);
    this[kState][kFinalized] = true;
    return digest;
  },
});
Object.assign(Hmac.prototype, {
  update: shared.update,
  digest: function digest(this: Stream, encoding: unknown): Buffer | string {
    // Node: a second digest() returns an empty result instead of throwing.
    if (this[kState][kFinalized]) return encoding && encoding !== 'buffer' ? '' : Buffer.alloc(0);
    const enc = encoding ? `${encoding}` : '';
    const digest = encodeDigest(this[kHandle].digest(), enc);
    this[kState][kFinalized] = true;
    return digest;
  },
  _flush: shared._flush,
  _transform: shared._transform,
});

/** What a program holds as `crypto.Hash`, `crypto.Hmac`: Node's `util.deprecate` over the class. */
function deprecatedClass<T extends object>(
  cls: T,
  message: string,
  code: string,
  length: number,
): T {
  let warned = false;
  function deprecated(this: unknown, ...args: unknown[]): unknown {
    if (!warned) {
      warned = true;
      const process = publicNodeProcess() as { emitWarning(...args: string[]): void };
      process.emitWarning(message, 'DeprecationWarning', code);
    }
    return new.target === undefined
      ? Reflect.apply(cls as unknown as (...args: unknown[]) => unknown, this, args)
      : Reflect.construct(cls as unknown as new () => object, args, new.target);
  }
  Object.defineProperty(deprecated, 'length', { value: length, configurable: true });
  deprecated.prototype = (cls as unknown as { prototype: object }).prototype;
  return Object.setPrototypeOf(deprecated, cls) as T;
}
export const DeprecatedHash = deprecatedClass(
  Hash,
  'crypto.Hash constructor is deprecated.',
  'DEP0179',
  2,
);
export const DeprecatedHmac = deprecatedClass(
  Hmac,
  'crypto.Hmac constructor is deprecated.',
  'DEP0181',
  3,
);

export function createHash(algorithm: string, options?: unknown): Hash {
  return new Hash(algorithm, options);
}
export function createHmac(hmac: string, key: unknown, options?: unknown): Hmac {
  return new Hmac(hmac, key, options);
}

/** One-shot `crypto.hash(algorithm, data[, options])`, `options` an output encoding or an object. */
export function hash(algorithm: string, input: unknown, options?: unknown): string | Buffer {
  if (typeof algorithm !== 'string') throw invalidType('algorithm', ['string'], algorithm);
  if (typeof input !== 'string' && !ArrayBuffer.isView(input))
    throw invalidType('input', ['Buffer', 'TypedArray', 'DataView', 'string'], input);
  const core = CORES[plainName(algorithm)];
  const encoding = options === undefined ? 'hex' : options;
  const asBytes = typeof encoding === 'string' && encoding.toLowerCase() === 'buffer';
  if (core !== undefined && (asBytes || Buffer.isEncoding(encoding))) {
    const hasher = core();
    hasher.update(typeof input === 'string' ? new TextEncoder().encode(input) : viewBytes(input));
    const digest = hasher.digest();
    return encodeDigest(digest, asBytes ? '' : (encoding as string));
  }
  if (!nodeCryptoAvailable) {
    if (core === undefined)
      throw new NotImplementedError(`crypto.createHash('${plainName(algorithm)}')`);
    throw new NotImplementedError(`crypto.hash outputEncoding '${String(options)}'`);
  }
  return call('hash', [algorithm, input, options]) as string | Buffer;
}
