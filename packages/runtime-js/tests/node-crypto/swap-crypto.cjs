// Preload (`--require tsx/cjs -r ./swap-crypto.cjs`): `require('crypto')` of Node's own tests → the
// product's keys and signatures. What the product does not have yet stays native; a key crossing
// between the two is exported and imported. `Buffer` is the product's too: Node's tests ask
// `Buffer.isBuffer`. SWAP_CRYPTO_TRACE: file that receives "1" at exit when the asset was loaded.
'use strict';
const { appendFileSync } = require('node:fs');
const nativeBuffer = require('node:buffer');
const native = require('node:crypto');
const Module = require('node:module');
const { Buffer } = require('../../src/builtins/buffer.ts');
const { default: product } = require('../../src/builtins/crypto.ts');
const { loadedNodeCrypto } = require('../../src/node-crypto/loaded.ts');

const FORMATS = {
  secret: undefined,
  private: { format: 'der', type: 'pkcs8' },
  public: { format: 'der', type: 'spki' },
};
const moveKey = (key, to) => {
  if (key.type === 'secret') return to.createSecretKey(key.export());
  const format = FORMATS[key.type];
  const create = key.type === 'private' ? to.createPrivateKey : to.createPublicKey;
  return create({ key: key.export(format), ...format });
};
const toProduct = (key) => {
  if (!(key instanceof native.KeyObject)) return key;
  try {
    return moveKey(key, product);
  } catch (error) {
    // Node's row for a curve without an OID: no key format carries it across.
    if (error.code === 'ERR_OSSL_MISSING_OID') return key;
    throw error;
  }
};
const toNative = (arg) => {
  if (arg instanceof product.KeyObject) return moveKey(arg, native);
  if (arg?.key instanceof product.KeyObject) return { ...arg, key: moveKey(arg.key, native) };
  return arg;
};

const mixed = { ...native, webcrypto: native.webcrypto };
for (const name of ['KeyObject', 'Sign', 'Verify', 'createPrivateKey', 'createPublicKey'])
  mixed[name] = product[name];
for (const name of ['createSecretKey', 'createSign', 'createVerify', 'sign', 'verify'])
  mixed[name] = product[name];
mixed.timingSafeEqual = product.timingSafeEqual;
mixed.createHmac = product.createHmac;
mixed.generateKeySync = (...args) => toProduct(native.generateKeySync(...args));
mixed.generateKeyPairSync = (...args) => {
  const { publicKey, privateKey } = native.generateKeyPairSync(...args);
  return { publicKey: toProduct(publicKey), privateKey: toProduct(privateKey) };
};
for (const name of ['publicEncrypt', 'publicDecrypt', 'privateEncrypt', 'privateDecrypt'])
  mixed[name] = (...args) => Buffer.from(native[name](...args.map(toNative)));
for (const name of ['createCipheriv', 'createDecipheriv'])
  mixed[name] = (...args) => native[name](...args.map(toNative));

globalThis.Buffer = Buffer;
nativeBuffer.Buffer = Buffer;
const load = Module._load;
Module._load = function (id, ...rest) {
  return id === 'crypto' || id === 'node:crypto' ? mixed : load.call(this, id, ...rest);
};
const trace = process.env.SWAP_CRYPTO_TRACE;
process.on('exit', () => {
  if (loadedNodeCrypto() !== undefined) appendFileSync(trace, '1');
});
