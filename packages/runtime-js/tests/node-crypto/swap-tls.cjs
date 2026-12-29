// Preload (`--expose-internals -r <bundle of this>`): Node's own `lib/tls.js`, `lib/https.js` and their tests run
// over the product's OpenSSL, `crypto`, `tls_wrap` and `js_stream` of `node-crypto.wasm` (host.ts). A socket of
// the system carries the bytes: its handle is no stream of the module's, so one of `JSStream`s stands between.
'use strict';
const fs = require('node:fs');
const util = require('node:util');
const { emitWarning } = process;
process.emitWarning = () => {};
const { internalBinding } = require('internal/test/binding');
process.emitWarning = emitWarning;
const { createCryptoBinding } = require('../../src/node-crypto/host.ts');

const { WriteWrap, ShutdownWrap, streamBaseState, ...state } = internalBinding('stream_wrap');
const uv = internalBinding('uv');
const { setImmediate } = globalThis;
const { getRandomValues } = globalThis.crypto;
const wasm = new WebAssembly.Module(fs.readFileSync(process.env.SWAP_TLS_WASM));
const { Instance } = WebAssembly;
WebAssembly.Instance = class extends Instance {
  constructor(...args) {
    super(...args);
    globalThis.__tlsMemory = () => this.exports.memory.buffer.byteLength;
  }
};
const product = createCryptoBinding(wasm, {
  Buffer,
  types: util.types,
  viewBytes: (value) =>
    ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : new Uint8Array(value),
  now: Date.now,
  randomFill: (bytes) => {
    for (let at = 0; at < bytes.length; at += 65536)
      getRandomValues.call(globalThis.crypto, bytes.subarray(at, at + 65536));
  },
  schedule: setImmediate,
  emitWarning: (...args) => process.emitWarning(...args),
  symbols: internalBinding('symbols'),
  streamBaseState,
});
WebAssembly.Instance = Instance;
const { JSStream } = product.js_stream;

/** The system's handle as a stream of the module's. */
function carried(handle) {
  const stream = new JSStream();
  stream.onreadstart = () => handle.readStart();
  stream.onreadstop = () => handle.readStop();
  stream.isClosing = () => false;
  stream.onread = () => {}; // what comes once TLS has left it, as at the system's handle
  stream.onwrite = (req, parts) => {
    const own = new WriteWrap();
    own.handle = handle;
    own.oncomplete = (status) => stream.finishWrite(req, status);
    const error =
      parts.length === 1 ? handle.writeBuffer(own, parts[0]) : handle.writev(own, parts, true);
    if (error === 0 && !streamBaseState[state.kLastWriteWasAsync])
      setImmediate(() => stream.finishWrite(req, 0));
    return error;
  };
  stream.onshutdown = (req) => {
    const own = new ShutdownWrap();
    own.handle = handle;
    own.oncomplete = (status) => stream.finishShutdown(req, status);
    return handle.shutdown(own);
  };
  handle.onread = (buffer) => {
    const read = streamBaseState[state.kReadBytesOrError];
    if (read > 0)
      stream.readBuffer(new Uint8Array(buffer, streamBaseState[state.kArrayBufferOffset], read));
    else if (read === uv.UV_EOF || read < 0) stream.emitEOF();
  };
  return stream;
}

const nativeKey = internalBinding('crypto').KeyObjectHandle;
const { wrap } = product.tls_wrap;
product.tls_wrap.wrap = (handle, ...rest) =>
  wrap(handle instanceof JSStream ? handle : carried(handle), ...rest);
for (const name of ['crypto', 'tls_wrap', 'js_stream'])
  for (const key of Object.keys(product[name])) {
    const native = internalBinding(name);
    try {
      native[key] = product[name][key];
    } catch {} // `HAVE_SSL_TRACE`
  }
// The system's HTTP parser would read the module's stream as one of its own C++ objects.
product.tls_wrap.TLSWrap.prototype._consumed = true;
// `internal/crypto/keys` is in Node's snapshot, with the class of before.
Object.defineProperty(nativeKey, Symbol.hasInstance, {
  value: (value) => value instanceof product.crypto.KeyObjectHandle,
});
process.on('exit', () => {
  if (process.env.SWAP_TLS_TRACE) fs.appendFileSync(process.env.SWAP_TLS_TRACE, 'loaded\n');
});
