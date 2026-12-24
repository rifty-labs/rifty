// Preload (`--require tsx/cjs -r ./swap-crypto.cjs`): `require('crypto')` of Node's own tests → the
// product's. What the product does not have stays native. `Buffer` is the product's too, also as `fs.readFileSync` returns it, since Node's tests
// ask for one; so are `util.promisify`, by whose symbol the product names its results, and warnings. SWAP_CRYPTO_TRACE: file that receives "loaded <recorded bytes read>" at exit when the asset was loaded.
'use strict';
const fs = require('node:fs');
const nativeBuffer = require('node:buffer');
const native = require('node:crypto');
const Module = require('node:module');
const util = require('node:util');
// SWAP_CRYPTO_SEED: the OS's random bytes are a recorded stream (AES-CTR keyed by the seed), so a search for
// a prime takes the same steps every run. Set before the product loads: it takes the reader then.
const seed = process.env.SWAP_CRYPTO_SEED;
let recorded = 0;
if (seed !== undefined) {
  const key = native.createHash('sha256').update(seed).digest();
  const stream = native.createCipheriv('aes-256-ctr', key, Buffer.alloc(16));
  globalThis.crypto.getRandomValues = (view) => {
    recorded += view.length;
    view.set(stream.update(new Uint8Array(view.length)));
    return view;
  };
}
const { Buffer: ProductBuffer } = require('../../src/builtins/buffer.ts');
const { baseBuiltins } = require('../../src/builtins/groups/base.ts');
const { riftyProcess } = require('../../src/builtins/process.ts');
const { promisify } = require('../../src/builtins/util.ts');
const { loadedNodeCrypto } = require('../../src/node-crypto/loaded.ts');

const product = baseBuiltins.builtins.crypto();
const mixed = { ...native, webcrypto: native.webcrypto };
for (const [name, value] of Object.entries(product))
  if (typeof value === 'function') mixed[name] = value;

globalThis.Buffer = ProductBuffer;
nativeBuffer.Buffer = ProductBuffer;
util.promisify = promisify;
riftyProcess.emitWarning = process.emitWarning.bind(process);
const { readFileSync } = fs;
fs.readFileSync = (...args) => {
  const data = readFileSync(...args);
  return typeof data === 'string'
    ? data
    : ProductBuffer.from(data.buffer, data.byteOffset, data.length);
};
const load = Module._load;
Module._load = function (id, ...rest) {
  return id === 'crypto' || id === 'node:crypto' ? mixed : load.call(this, id, ...rest);
};
const trace = process.env.SWAP_CRYPTO_TRACE;
process.on('exit', () => {
  if (loadedNodeCrypto() !== undefined) fs.appendFileSync(trace, `loaded ${recorded}`);
});
