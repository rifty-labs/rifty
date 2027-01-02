import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  patchesSharedRealm: true,
  code: `
    const { Buffer } = require('node:buffer');
    const search = (buf, needle, offset) => console.log(offset,
      buf.indexOf(needle, offset), buf.lastIndexOf(needle, offset), buf.includes(needle, offset));

    const view = Buffer.from('xabababay').subarray(1, 8);
    const overlap = new Uint8Array([0, 97, 98, 97, 0]).subarray(1, 4);
    for (const needle of [overlap, 'abba', 'ab', 'x', 97 + 256, '', Buffer.alloc(8)]) {
      for (const offset of [undefined, -8, -7, -3, -1, 0, 1, 1.5, 2, 4, 5, 7, 8, NaN]) {
        search(view, needle, offset);
      }
    }

    // Same endpoints, different interior mismatches on either side of the hit.
    search(Buffer.from('abacaacabaababaacabaabaca'), 'ababa');
    const marker = Buffer.alloc(128);
    marker[127] = 1;
    const body = Buffer.alloc(8192);
    search(body, marker);
    body[body.length - 1] = 1;
    search(body, marker);
    marker[64] = 2;
    search(body, marker);

    // Guest patches must not intercept the byte scan.
    const proto = Object.getPrototypeOf(Uint8Array.prototype);
    const { indexOf, lastIndexOf } = proto;
    let result;
    try {
      proto.indexOf = proto.lastIndexOf = () => { throw new Error('intercepted'); };
      result = [view.indexOf('ba'), view.lastIndexOf('ab'), view.includes(120)];
    } finally {
      proto.indexOf = indexOf;
      proto.lastIndexOf = lastIndexOf;
    }
    console.log(result.join(','));

    for (const method of ['indexOf', 'lastIndexOf', 'includes']) {
      try { console.log(view[method]('a', 0, 'bogus')); }
      catch (e) { console.log(e.name, e.code, e.message); }
    }
  `,
};

export default c;
