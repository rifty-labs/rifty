import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const { Buffer } = require('node:buffer');

    // An overlapping first write may change the source, never the pattern repeated.
    for (const [from, to, start, end] of [
      [2, 5, 1, 8], [0, 3, 1, 8], [4, 7, 1, 8], [1, 4, 1, 8], [2, 7, 3, 5], [3, 4, 0, 8],
    ]) {
      const b = Buffer.from('abcdefgh');
      const result = b.fill(b.subarray(from, to), start, end);
      console.log(from, to, start, end, result === b, b.toString());
    }
    for (const Store of [ArrayBuffer, SharedArrayBuffer]) {
      const store = new Store(16);
      const all = Buffer.from(store);
      all.set(Buffer.from('0123456789abcdef'));
      const b = Buffer.from(store, 2, 12);
      for (const src of [new DataView(store, 5, 3), new Uint16Array(store, 4, 2)]) {
        console.log(Store.name, b.fill(src, 1, 11) === b, all.toString('hex'));
      }
    }

    for (const [value, enc] of [
      [' ', 'utf8'], ['xy', 'utf8'], ['Δ🌍', 'utf8'], ['é', 'utf8'], ['é', 'ascii'],
      ['Ā', 'binary'], ['z', 'UCS-2'], ['abcd', 'hex'], ['AQID', 'base64'], ['', 'hex'],
      [Uint8Array.of(0, 1, 255), undefined],
    ]) {
      for (const n of [0, 1, 2, 5, 17, 65537]) {
        const b = Buffer.alloc(n + 4, 0xee);
        const result = b.fill(value, 3, n + 3, enc);
        console.log(enc, n, result === b, b.reduce((h, v) => (31 * h + v) >>> 0, 0));
      }
    }

    const check = (...args) => {
      const b = Buffer.alloc(4, 0xee);
      try { console.log(b.fill(...args) === b, b.toString('hex')); }
      catch (e) { console.log(e.name, e.code, e.message, b.toString('hex')); }
    };
    check('ab', undefined, 2, 'hex');
    check('ab', 0, 4, new String('hex'));
    check(1, 3, 2);
    check('xy', 5);
    check(new Uint8Array(0), 2, 2);
    check('zz', 2, 2, 'bad');
    check('xx', 1, 3, 'hex');
    check('ab', null);
    check('ab', 0.5);
    check('ab', 1, NaN);
    check('ab', -1);
    check('ab', 0, 5);
    check(Uint8Array.of(1), 'hex');

    const empty = Buffer.alloc(0);
    try { console.log('empty', empty.fill(new Uint8Array(0)) === empty); }
    catch (e) { console.log(e.code); }
    const short = Buffer.alloc(4, 0xee);
    Object.defineProperty(short, 'length', { value: 10 });
    for (const value of [1, 'xy', Uint8Array.of(1, 2)]) {
      try { short.fill(value); }
      catch (e) { console.log(e.code, e.message); }
      console.log(Array.from(short).join(','));
    }

    const b = Buffer.alloc(19, 0xee);
    const pattern = Uint8Array.of(1, 2, 3);
    const fail = () => { throw Error('guest override'); };
    for (const key of ['buffer', 'byteOffset', 'byteLength', 'constructor'])
      Object.defineProperty(pattern, key, { get: fail });
    b.set = b.copyWithin = b.subarray = fail;
    const proto = Object.getPrototypeOf(Uint8Array.prototype);
    const { set, copyWithin, subarray, fill } = proto;
    try {
      proto.set = proto.copyWithin = proto.subarray = proto.fill = fail;
      b.fill(pattern, 1, 18).fill(pattern, 2, 4).fill('xy', 5, 14).fill(' ', 7, 10).fill(42, 8, 9);
      b.fill('abzz', 9, 11, 'hex').fill('AQID!', 11, 16, 'base64');
    } catch (e) {
      console.log(e.message);
    } finally {
      Object.assign(proto, { set, copyWithin, subarray, fill });
    }
    console.log(Array.from(b).join(','));
  `,
};

export default c;
