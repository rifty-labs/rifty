/**
 * `node:crypto`'s keys and signatures: Node's own, in the on-demand asset (`../node-crypto`). These
 * are what a program reads without loading it: each call or `new` does. A realm that cannot read the
 * asset has none of them (`undefined`, ADR-0623), so a library's own fallback runs there.
 */
import { viewBytes } from '../node-crypto/bytes.ts';
import { nodeCrypto, nodeCryptoAvailable } from '../node-crypto/load.ts';
import { type NodeCrypto, isKeyObject, loadedNodeCrypto } from '../node-crypto/loaded.ts';

type Callable = (...args: unknown[]) => unknown;
type Class = Callable & { prototype: object };

/** The asset; at its load the classes here and Node's become one: `instanceof`, `constructor`. */
export function asset(): NodeCrypto {
  const known = loadedNodeCrypto();
  if (known !== undefined) return known;
  const real = nodeCrypto();
  // Node's classes that are functions: its members move onto the prototype a program may hold already.
  for (const [mine, theirs] of [
    [Cipheriv, real.Cipheriv],
    [Decipheriv, real.Decipheriv],
    [DiffieHellman, real.DiffieHellman],
    [DiffieHellmanGroup, real.DiffieHellmanGroup],
    [ECDH, real.ECDH],
    [Sign, real.Sign],
    [Verify, real.Verify],
  ] as unknown as [Class, Class][]) {
    const { constructor: _theirs, ...members } = Object.getOwnPropertyDescriptors(theirs.prototype);
    Object.defineProperties(mine.prototype, members as PropertyDescriptorMap);
    Object.setPrototypeOf(mine.prototype, Object.getPrototypeOf(theirs.prototype));
    Object.setPrototypeOf(mine, Object.getPrototypeOf(theirs));
    theirs.prototype = mine.prototype;
  }
  // Classes: their prototype is fixed, so the one here is replaced.
  for (const [mine, theirs] of [
    [KeyObject, real.KeyObject],
    [X509Certificate, real.X509Certificate],
  ] as unknown as [Class, Class][]) {
    Object.setPrototypeOf(mine, Object.getPrototypeOf(theirs));
    // A class made of it before now has the old one.
    Object.setPrototypeOf(mine.prototype, theirs.prototype);
    mine.prototype = theirs.prototype;
    Object.defineProperty(mine.prototype, 'constructor', { value: mine });
  }
  const made = (real.InternalX509Certificate as unknown as Class).prototype;
  (made as { constructor: unknown }).constructor = X509Certificate;
  return real;
}

/** A call (`Sign.call(this)` of an ES5 subclass too), or `new` (a subclass's too), of Node's class. */
function classCall(
  name:
    | 'Cipheriv'
    | 'Decipheriv'
    | 'DiffieHellman'
    | 'DiffieHellmanGroup'
    | 'ECDH'
    | 'KeyObject'
    | 'Sign'
    | 'Verify'
    | 'X509Certificate',
  self: unknown,
  args: unknown[],
  target: unknown,
): object {
  const real = asset()[name] as unknown as Callable;
  if (target === undefined) return Reflect.apply(real, self, args) as object;
  return Reflect.construct(real, args, target as Callable);
}
export function KeyObject(this: unknown, type: unknown, handle: unknown): object {
  return classCall('KeyObject', this, [type, handle], new.target);
}
KeyObject.from = function from(key: unknown): unknown {
  return (asset().KeyObject as unknown as { from: Callable }).from(key);
};
export function X509Certificate(this: unknown, buffer: unknown): object {
  return classCall('X509Certificate', this, [buffer], new.target);
}
export function Sign(this: unknown, algorithm: unknown, options: unknown): object {
  return classCall('Sign', this, [algorithm, options], new.target);
}
export function Verify(this: unknown, algorithm: unknown, options: unknown): object {
  return classCall('Verify', this, [algorithm, options], new.target);
}
export function Cipheriv(
  this: unknown,
  cipher: unknown,
  key: unknown,
  iv: unknown,
  options: unknown,
): object {
  return classCall('Cipheriv', this, [cipher, key, iv, options], new.target);
}
export function Decipheriv(
  this: unknown,
  cipher: unknown,
  key: unknown,
  iv: unknown,
  options: unknown,
): object {
  return classCall('Decipheriv', this, [cipher, key, iv, options], new.target);
}
export function DiffieHellman(
  this: unknown,
  sizeOrKey: unknown,
  keyEncoding: unknown,
  generator: unknown,
  genEncoding: unknown,
): object {
  const args = [sizeOrKey, keyEncoding, generator, genEncoding];
  return classCall('DiffieHellman', this, args, new.target);
}
export function DiffieHellmanGroup(this: unknown, name: unknown): object {
  return classCall('DiffieHellmanGroup', this, [name], new.target);
}
export function ECDH(this: unknown, curve: unknown): object {
  return classCall('ECDH', this, [curve], new.target);
}
ECDH.convertKey = function convertKey(...args: unknown[]): unknown {
  return (asset().ECDH as unknown as { convertKey: Callable }).convertKey(...args);
};
Object.defineProperty(ECDH.convertKey, 'length', { value: 5, configurable: true });

/** Calls the asset's `name`, loading it first. */
export const call = (name: keyof NodeCrypto, args: unknown[]): unknown =>
  (asset()[name] as Callable)(...args);

function createPrivateKey(key: unknown): unknown {
  return call('createPrivateKey', [key]);
}
function createPublicKey(key: unknown): unknown {
  return call('createPublicKey', [key]);
}
function createSecretKey(key: unknown, encoding: unknown): unknown {
  return call('createSecretKey', [key, encoding]);
}
function createSign(algorithm: unknown, options: unknown): unknown {
  return call('createSign', [algorithm, options]);
}
function createVerify(algorithm: unknown, options: unknown): unknown {
  return call('createVerify', [algorithm, options]);
}
// Node's own names for `crypto.sign` and `crypto.verify`.
function signOneShot(algorithm: unknown, data: unknown, key: unknown, callback: unknown): unknown {
  return call('sign', [algorithm, data, key, callback]);
}
function verifyOneShot(
  algorithm: unknown,
  data: unknown,
  key: unknown,
  signature: unknown,
  callback: unknown,
): unknown {
  return call('verify', [algorithm, data, key, signature, callback]);
}

export const cryptoKeys = nodeCryptoAvailable
  ? {
      KeyObject,
      Sign,
      Verify,
      X509Certificate,
      createPrivateKey,
      createPublicKey,
      createSecretKey,
      createSign,
      createVerify,
      sign: signOneShot,
      verify: verifyOneShot,
    }
  : {};

/** A secret `KeyObject`'s bytes for `createHmac`; `undefined`: not a `KeyObject`. */
export const secretKeyBytes = (key: unknown): Uint8Array | undefined =>
  isKeyObject(key) ? asset().secretKeyBytes(key) : undefined;

const bytesOf = (value: unknown, name: string): Uint8Array => {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || isShared(value))
    return viewBytes(value as ArrayBuffer);
  throw Object.assign(
    new TypeError(
      `The "${name}" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.`,
    ),
    { code: 'ERR_INVALID_ARG_TYPE' },
  );
};
const isShared = (value: unknown): boolean =>
  typeof SharedArrayBuffer === 'function' && value instanceof SharedArrayBuffer;

export function timingSafeEqual(...args: unknown[]): boolean {
  const a = bytesOf(args[0], 'buf1');
  const b = bytesOf(args[1], 'buf2');
  if (a.length !== b.length)
    throw Object.assign(new RangeError('Input buffers must have the same byte length'), {
      code: 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH',
    });
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= (a[i] as number) ^ (b[i] as number);
  return difference === 0;
}
