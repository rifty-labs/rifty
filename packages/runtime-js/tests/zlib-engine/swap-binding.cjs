// Preload (`--require tsx/cjs -r ./swap-binding.cjs`): Node's native `binding.Zlib`,
// `BrotliEncoder`, `BrotliDecoder` and `binding.crc32` → the product's, so Node's own lib/zlib.js runs
// on them (zstd stays native). lib/zlib.js reads them from `process.binding('zlib')` (= internalBinding('zlib')) when it
// loads. Must not load node:zlib: Node's tests patch buffer.kMaxLength before requiring it.
// ZLIB_ENGINE_TRACE: file that receives "<handle writes> <crc32 calls>" of this process at exit.
'use strict';
const { appendFileSync, readFileSync } = require('node:fs');
const { BrotliEngine, ZlibEngine } = require('../../src/zlib-engine/engine.ts');
const { createBrotliBinding, createZlibBinding } = require('../../src/zlib-engine/handle.ts');
const { zlibWasmBytes } = require('../../src/zlib-engine/wasm-bytes.ts');

const product = createZlibBinding(
  () => new ZlibEngine(zlibWasmBytes()),
  setImmediate,
  setImmediate,
);
const { Zlib } = product;
const brotli = createBrotliBinding(
  () =>
    new BrotliEngine(readFileSync(require.resolve('../../src/zlib-engine/generated/brotli.wasm'))),
  setImmediate,
  setImmediate,
);
let crc32 = product.crc32;
const trace = process.env.ZLIB_ENGINE_TRACE;
if (trace) {
  let writes = 0;
  let crcs = 0;
  for (const { prototype } of [Zlib, brotli.BrotliEncoder, brotli.BrotliDecoder])
    for (const m of ['write', 'writeSync']) {
      const f = prototype[m];
      prototype[m] = function (...a) {
        writes++;
        return f.apply(this, a);
      };
    }
  crc32 = (data, value) => {
    crcs++;
    return product.crc32(data, value);
  };
  process.on('exit', () => appendFileSync(trace, `${writes} ${crcs}\n`));
}
const binding = process.binding('zlib');
binding.Zlib = Zlib;
Object.assign(binding, brotli);
binding.crc32 = crc32;
