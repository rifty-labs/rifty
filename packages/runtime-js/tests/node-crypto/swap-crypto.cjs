// Preload (`--require tsx/cjs -r ./swap-crypto.cjs`): `require('crypto')` of Node's own tests → the
// product's. What the product does not have yet stays native, and a key goes there exported and
// imported. `Buffer` is the product's too, also as `fs.readFileSync` returns it, since Node's tests
// ask for one; so are `util.promisify`, by whose symbol the product names its results, and warnings. SWAP_CRYPTO_TRACE: file that receives "1" at exit when the asset was loaded.
'use strict';
const fs = require('node:fs');
const nativeBuffer = require('node:buffer');
const native = require('node:crypto');
const Module = require('node:module');
const util = require('node:util');
const { Buffer } = require('../../src/builtins/buffer.ts');
const { default: product } = require('../../src/builtins/crypto.ts');
const { riftyProcess } = require('../../src/builtins/process.ts');
const { promisify } = require('../../src/builtins/util.ts');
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
const toNative = (arg) => {
  if (arg instanceof product.KeyObject) return moveKey(arg, native);
  if (arg?.key instanceof product.KeyObject) return { ...arg, key: moveKey(arg.key, native) };
  return arg;
};

const mixed = { ...native, webcrypto: native.webcrypto };
// The hash core is not Node's stream yet, and `getCurves` lists none before ECDH.
const NATIVE = ['Hash', 'createHash', 'getCurves', 'getHashes', 'hash'];
for (const [name, value] of Object.entries(product))
  if (typeof value === 'function' && !NATIVE.includes(name)) mixed[name] = value;
for (const name of ['publicEncrypt', 'publicDecrypt', 'privateEncrypt', 'privateDecrypt'])
  mixed[name] = (...args) => Buffer.from(native[name](...args.map(toNative)));

globalThis.Buffer = Buffer;
nativeBuffer.Buffer = Buffer;
util.promisify = promisify;
riftyProcess.emitWarning = process.emitWarning.bind(process);
const { readFileSync } = fs;
fs.readFileSync = (...args) => {
  const data = readFileSync(...args);
  return typeof data === 'string' ? data : Buffer.from(data.buffer, data.byteOffset, data.length);
};
const load = Module._load;
Module._load = function (id, ...rest) {
  return id === 'crypto' || id === 'node:crypto' ? mixed : load.call(this, id, ...rest);
};
const trace = process.env.SWAP_CRYPTO_TRACE;
process.on('exit', () => {
  if (loadedNodeCrypto() !== undefined) fs.appendFileSync(trace, '1');
});
