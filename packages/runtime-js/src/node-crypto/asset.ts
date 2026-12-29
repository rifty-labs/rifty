/**
 * The `rifty:lib` section of `node-crypto.wasm`: Node's `lib/internal/crypto` over the module's
 * binding. Bundled by `tools/publishing/generate-node-crypto.mjs`, evaluated by `load.ts`.
 */
import createNodeCryptoLib from './generated/node-crypto-lib.js';
import { createCryptoBinding } from './host.ts';
import type { NodeCryptoDeps } from './load.ts';
import type { NodeCrypto } from './loaded.ts';

type Mod = Record<string, unknown>;

export default function createNodeCrypto(
  module: WebAssembly.Module,
  deps: NodeCryptoDeps,
): NodeCrypto {
  // What a TLS connection reads: none is made here yet (ADR-0739, step 2).
  const tls = { symbols: {}, streamBaseState: new Int32Array(4) };
  const binding = createCryptoBinding(module, { ...deps, ...tls });
  const { gap, types } = deps;
  const internalBindings: Record<string, Mod> = {
    crypto: binding.crypto as Mod,
    constants: { crypto: deps.constants },
  };
  const bindings: Record<string, () => Mod> = {
    buffer: () => ({ Buffer: deps.Buffer, kMaxLength: deps.kMaxLength }),
    stream: () => ({ Transform: deps.Transform, Writable: deps.Writable }),
    string_decoder: () => ({ StringDecoder: deps.StringDecoder }),
    util: () => ({ format: deps.format, inspect: deps.inspect }),
    'rifty/io-errors': () => ({ kIsNodeError: deps.kIsNodeError }),
    'internal/options': () => ({ getOptionValue: () => undefined }),
    'internal/process/warning': () => ({ emitWarningSync: deps.emitWarning }),
    'internal/util/types': () => types as unknown as Mod,
    'internal/v8/startup_snapshot': () => ({ namespace: { isBuildingSnapshot: () => false } }),
    'internal/worker/js_transferable': () => ({
      kClone: Symbol('kClone'),
      kDeserialize: Symbol('kDeserialize'),
      markTransferMode: () => {},
    }),
  };
  const load = createNodeCryptoLib(
    deps.primordials,
    (id) => internalBindings[id] ?? gap(`internalBinding.${id}`),
    (id) => (bindings[id] ?? (() => gap(`crypto.require.${id}`)))(),
    { features: { openssl_is_boringssl: false }, emitWarning: deps.emitWarning },
  );
  const keys = load('internal/crypto/keys');
  const util = load('internal/crypto/util');
  const { signOneShot, verifyOneShot, Sign, Verify } = load('internal/crypto/sig');
  const { createSecretKey, createPublicKey, createPrivateKey, KeyObject } = keys;
  const prepareSecretKey = keys.prepareSecretKey as (key: unknown, encoding: undefined) => unknown;
  // The platform makes a CryptoKey only asynchronously. Absent, as in Node before 22.10: jose exports
  // the key as JWK instead (ADR-0623).
  for (const cls of [keys.SecretKeyObject, Object.getPrototypeOf(keys.PublicKeyObject)])
    Reflect.deleteProperty((cls as { prototype: object }).prototype, 'toCryptoKey');
  // The platform's CryptoKey carries no Node key: `isCryptoKey` (keys.js), which reads this symbol,
  // names the gap instead of calling it a wrong argument.
  if (typeof CryptoKey === 'function')
    Object.defineProperty(CryptoKey.prototype, util.kKeyObject as symbol, {
      get: () => gap('a CryptoKey as a node:crypto key'),
    });
  return {
    ...load('crypto'),
    ...load('internal/crypto/cipher'),
    ...load('internal/crypto/diffiehellman'),
    ...load('internal/crypto/hash'),
    ...load('internal/crypto/hkdf'),
    ...load('internal/crypto/keygen'),
    ...load('internal/crypto/pbkdf2'),
    ...load('internal/crypto/scrypt'),
    ...load('internal/crypto/x509'),
    KeyObject,
    Sign,
    Verify,
    createPrivateKey,
    createPublicKey,
    createSecretKey,
    getCiphers: util.getCiphers,
    getCurves: util.getCurves,
    getHashes: util.getHashes,
    sign: signOneShot,
    verify: verifyOneShot,
    isKeyObject: keys.isKeyObject,
    secretKeyBytes: (key: unknown) =>
      (prepareSecretKey(key, undefined) as { export(): Uint8Array }).export(),
  } as unknown as NodeCrypto;
}
