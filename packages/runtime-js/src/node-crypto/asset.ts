/**
 * The `rifty:lib` section of `node-crypto.wasm`: Node's `lib/internal/crypto` over the module's
 * binding. Bundled by `tools/publishing/generate-node-crypto.mjs`, evaluated by `load.ts`.
 */
import createNodeCryptoLib from './generated/node-crypto-lib.js';
import { createCryptoBinding } from './host.ts';
import type { NodeCryptoDeps } from './load.ts';
import type { NodeCrypto } from './loaded.ts';
import { getSystemErrorName } from './tls-streams.ts';
import { createTls, owner_symbol, tlsBindings, tlsInternalBindings, tlsOptions } from './tls.ts';

type Mod = Record<string, unknown>;

export default function createNodeCrypto(
  module: WebAssembly.Module,
  deps: NodeCryptoDeps,
): NodeCrypto {
  const symbols = { onpskexchange: Symbol('onpskexchange'), owner_symbol };
  const streamBaseState = new Int32Array(5);
  const binding = createCryptoBinding(module, { ...deps, symbols, streamBaseState });
  const { gap, types } = deps;
  const internalBindings: Record<string, Mod> = {
    crypto: binding.crypto as Mod,
    constants: { crypto: deps.constants },
  };
  const tlsInternal = tlsInternalBindings(deps, binding, symbols, streamBaseState);
  const options = tlsOptions(deps);
  const bindings: Record<string, () => Mod> = {
    ...tlsBindings(deps),
    buffer: () => ({ Buffer: deps.Buffer, kMaxLength: deps.kMaxLength }),
    stream: () => ({ Duplex: deps.Duplex, Transform: deps.Transform, Writable: deps.Writable }),
    string_decoder: () => ({ StringDecoder: deps.StringDecoder }),
    util: () => ({ format: deps.format, getSystemErrorName, inspect: deps.inspect }),
    'rifty/io-errors': () => ({ kIsNodeError: deps.kIsNodeError }),
    'internal/options': () => options,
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
    (id) => internalBindings[id] ?? tlsInternal[id]?.() ?? gap(`internalBinding.${id}`),
    (id) => (bindings[id] ?? (() => gap(`crypto.require.${id}`)))(),
    {
      features: { openssl_is_boringssl: false },
      versions: { openssl: true },
      emitWarning: deps.emitWarning,
      nextTick: deps.nextTick,
      get argv() {
        return deps.argv();
      },
      get env() {
        return deps.env();
      },
    },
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
    tls: () =>
      createTls(
        load,
        deps,
        tlsInternal.meet?.() as () => void,
        tlsInternal.store?.() as Parameters<typeof createTls>[3],
      ),
    secretKeyBytes: (key: unknown) =>
      (prepareSecretKey(key, undefined) as { export(): Uint8Array }).export(),
  } as unknown as NodeCrypto;
}
