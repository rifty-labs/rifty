/**
 * `Buffer.write(string, offset?, length?, encoding?)` must honor BOTH the
 * `length` (truncation) and the `encoding` arguments. Previously the rifty
 * implementation ignored both and always wrote utf8 to fit.
 *
 * The case binds the runtime's `node:buffer` to a local so the parity-runner
 * actually exercises `@riftydev/io`'s Buffer instead of the host's Node Buffer.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const { Buffer } = require('node:buffer');

    // ---- utf8 (default) ----
    const utf8 = Buffer.alloc(8, 0);
    const n1 = utf8.write('hello');
    console.log('utf8:', n1, utf8.toString('hex'));

    // ---- length truncation ----
    const tr = Buffer.alloc(8, 0);
    const n2 = tr.write('hello', 0, 3);
    console.log('trunc:', n2, tr.toString('hex'));

    // ---- utf16le ----
    const u16 = Buffer.alloc(8, 0);
    const n3 = u16.write('ab', 0, 4, 'utf16le');
    console.log('utf16:', n3, u16.toString('hex'));

    // ---- hex ----
    const hex = Buffer.alloc(4, 0);
    const n4 = hex.write('deadbeef', 0, 'hex');
    console.log('hex:', n4, hex.toString('hex'));

    // ---- ascii ----
    const ascii = Buffer.alloc(4, 0);
    const n5 = ascii.write('ABCD', 'ascii');
    console.log('ascii:', n5, ascii.toString('hex'));

    // ---- latin1 ----
    const lat = Buffer.alloc(4, 0);
    const n6 = lat.write('\\xff\\x80\\x40\\x10', 'latin1');
    console.log('latin1:', n6, lat.toString('hex'));

    // ---- base64 ----
    const b64 = Buffer.alloc(6, 0);
    const n7 = b64.write('aGVsbG8h', 0, 'base64');
    console.log('base64:', n7, b64.toString('utf8'));

    // ---- offset + utf16le length truncation ----
    const off = Buffer.alloc(10, 0);
    const n8 = off.write('xyz', 2, 4, 'utf16le');
    console.log('off:', n8, off.toString('hex'));

    // ---- length=0 ----
    const zero = Buffer.alloc(4, 0xff);
    const n9 = zero.write('abc', 0, 0);
    console.log('zero:', n9, zero.toString('hex'));

    // Count and guard bytes around a nested view, including cuts inside a surrogate pair.
    for (const [enc, text] of [
      ['utf8', 'Aé€😄\\ud800X\\udc00'], ['utf8', '\\udc00\\ud800😄'], ['ucs2', '😄Z'],
      ['ascii', 'é😄X'], ['binary', 'é😄X'], ['hex', 'aabbccf'], ['hex', '41zz42'],
      ['base64', '  ! Q U J D RA=='], ['base64url', '  ! - _ 8'],
    ]) {
      const out = [];
      for (let length = 0; length <= 18; length++) {
        const parent = Buffer.alloc(24, 0xde);
        const view = parent.subarray(2, 22).subarray(1, 19);
        out.push([view.write(text, 2, length, enc), parent.toString('hex')]);
      }
      console.log(enc, JSON.stringify(out));
    }

    for (const store of [new SharedArrayBuffer(12), new ArrayBuffer(12, { maxByteLength: 16 })]) {
      const b = Buffer.from(store, 2, 8);
      const n = b.write('€😄'.repeat(10000), 1, 6);
      const m = Buffer.prototype.utf8Write.call(new DataView(store, 5, 6), '😄!', 1, 4);
      console.log('view', n, m, Buffer.from(store).toString('hex'));
    }

    const parent = Buffer.alloc(10, 0xde);
    const view = parent.subarray(2, 8);
    const fail = () => { throw new Error('patched'); };
    for (const key of ['set', 'subarray', 'buffer', 'byteOffset', 'length'])
      Object.defineProperty(view, key, { get: fail });
    const original = TextEncoder.prototype.encodeInto;
    try {
      TextEncoder.prototype.encodeInto = fail;
      const n = view.write('a😄bc', 1);
      console.log('primordials', n, parent.toString('hex'));
    } finally {
      TextEncoder.prototype.encodeInto = original;
    }
    const detached = Buffer.from(new ArrayBuffer(8));
    detached.buffer.transfer();
    console.log('detached', detached.write('abc'));
    const rab = new ArrayBuffer(16, { maxByteLength: 16 });
    const fixed = Buffer.from(rab, 4, 6);
    try { fixed.write('abc', 0, 3, { toString() { rab.resize(6); return 'utf8'; } }); }
    catch (e) { console.log('shrunk', e.code, e.message); }
    console.log('guard', Buffer.from(rab).toString('hex'));
    for (const args of [[42, 0, 0], ['x', 1.5], ['x', {}, 1], ['x', 0, NaN], ['x', 0, 5]]) {
      try { console.log('wrote', zero.write(...args)); }
      catch (e) { console.log('invalid', e.code, e.message); }
    }
  `,
};

export default c;
