import type { ParityCase } from '../../src/types.ts';

export default {
  patchesSharedRealm: true,
  code: `
    const saved = Object.defineProperty;
    const wasm = globalThis.WebAssembly;
    const Encoder = globalThis.TextEncoder;
    let z, crc, data;
    try {
      Object.defineProperty = () => { throw Error('patched'); };
      Object.prototype.get = () => 42;
      z = require('node:zlib');
      delete Object.prototype.get;
      globalThis.WebAssembly = undefined;
      globalThis.TextEncoder = undefined;
      crc = z.crc32('abc');
      data = z.gzipSync('abc');
    } finally {
      delete Object.prototype.get;
      Object.defineProperty = saved;
      globalThis.WebAssembly = wasm;
      globalThis.TextEncoder = Encoder;
    }
    console.log(crc, z.gunzipSync(data).toString());
    const a = new Uint8Array([1, 2, 3]);
    for (const v of [a, new DataView(a.buffer)]) {
      Object.defineProperty(v, 'byteOffset', { get() { throw Error('offset'); } });
      console.log(z.crc32(v), z.deflateSync(v).toString('hex'));
    }
    const s = z.createDeflateRaw();
    const tick = process.nextTick;
    const pending = [];
    process.nextTick = (fn, ...args) =>
      args.length ? tick.call(process, fn, ...args) : pending.push(fn);
    s.write('x', () => setImmediate(() => {
      process.nextTick = tick;
      console.log(pending.length);
      s.destroy();
      for (const fn of pending) fn();
    }));
  `,
} satisfies ParityCase;
