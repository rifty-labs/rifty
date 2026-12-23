/**
 * `fs.readSync`/`fs.read` fill any ArrayBufferView, its offset and length in bytes.
 * PGlite on a directory reads into an `Int8Array` (Emscripten's `HEAP8`).
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const fs = require('node:fs');
    fs.writeFileSync('a', 'hello world');
    const fd = fs.openSync('a', 'r');
    const bytes = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('latin1');
    const make = {
      Int8Array: () => new Int8Array(6),
      Uint8ClampedArray: () => new Uint8ClampedArray(6),
      Uint16Array: () => new Uint16Array(3),
      Float64Array: () => new Float64Array(1),
      DataView: () => new DataView(new ArrayBuffer(8), 1, 6),
    };
    for (const [name, view] of Object.entries(make)) {
      let v = view();
      console.log(name, fs.readSync(fd, v, 1, 4, 0), JSON.stringify(bytes(v)));
      v = view();
      console.log(name, 'whole', fs.readSync(fd, v, { position: 2 }), JSON.stringify(bytes(v)));
    }
    for (const bad of [new ArrayBuffer(4), [0, 0], 'text', null, undefined, 5]) {
      try { console.log(fs.readSync(fd, bad, 0, 2, 0)); }
      catch (e) { console.log(e.name, e.code, e.message); }
      // fs.read checks it at the call, before the callback, in every argument form.
      const cb = (e, n) => console.log('called back', e?.code, n);
      for (const args of [[bad, 0, 2, 0, cb], [bad, 0, 0, 0, cb], [bad, 0, 2, 0], [bad, {}, cb],
        [{ buffer: bad ?? null }, cb]]) {
        try { fs.read(fd, ...args); }
        catch (e) { console.log(e.name, e.code, e.message); }
      }
    }
    const next = (name, view) => new Promise((done) => {
      const v = view();
      fs.read(fd, v, 1, 4, 0, (e, n, out) => {
        console.log('read', name, e, n, out === v, JSON.stringify(bytes(v)));
        fs.read(fd, v, (e2, n2, out2) => { console.log('whole', n2, out2 === v); done(); });
      });
    });
    (async () => {
      for (const [name, view] of Object.entries(make)) await next(name, view);
      const out = fs.openSync('b', 'w+');
      const heap = new Int8Array([0, 65, 66, 67]);
      console.log(fs.writeSync(out, heap, 1, 3, 0), fs.readFileSync('b', 'utf8'));
    })();
  `,
};

export default c;
