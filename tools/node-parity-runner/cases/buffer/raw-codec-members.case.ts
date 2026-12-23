/**
 * `buf.latin1Slice` … `utf8Write`: Node's undocumented codec members. busboy (multer, Nest and
 * Express uploads) decodes every part header with `latin1Slice` / `utf8Slice` / `ucs2Slice`.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const { Buffer } = require('node:buffer');
    const t = (label, f) => {
      try { console.log(label, JSON.stringify(f())); }
      catch (e) { console.log(label, e.name, e.code, e.message); }
    };
    const P = Buffer.prototype;
    const CODECS = ['ascii', 'base64', 'base64url', 'latin1', 'hex', 'ucs2', 'utf8'];
    const args = (a) => '(' + a.map(String).join(',') + ')';

    for (const codec of CODECS) for (const kind of ['Slice', 'Write']) {
      const key = codec + kind;
      const { value: fn, ...d } = Object.getOwnPropertyDescriptor(P, key) ?? {};
      console.log(key, typeof fn, fn?.name === '', fn?.length, JSON.stringify(d));
    }

    const text = Buffer.from('h\\u00e9llo \\u20ac!', 'utf8');
    const ranges = [[], [0], [2], [2, 5], [5, 2], [-1], [0, -1], [0, 99], [99], ['1', '3'],
      [1.9, 3.9], [NaN, 3], [null, null], [undefined, 3], [Infinity], [{}, 2]];
    for (const codec of CODECS) for (const r of ranges)
      t(codec + 'Slice' + args(r), () => text[codec + 'Slice'](...r));

    const sources = { hex: '616263ff', base64: 'aGVsbG8_', base64url: 'aGVsbG8_' };
    const windows = [[], [2], [2, 3], [0, 99], [8], [9], [-1], [0, -1], ['2'], [undefined, 2],
      [null, 2], [1.5, 2.5], [NaN], [Infinity], [0, 0]];
    for (const codec of CODECS) {
      const source = sources[codec] ?? 'h\\u00e9\\u20acllo wo';
      for (const w of windows) t(codec + 'Write' + args(w), () => {
        const into = Buffer.alloc(8, 1);
        return [into[codec + 'Write'](source, ...w), into.toString('hex')];
      });
      t(codec + 'Write(5)', () => Buffer.alloc(4)[codec + 'Write'](5));
      t(codec + 'Write()', () => Buffer.alloc(4)[codec + 'Write']());
      t(codec + 'Slice on {}', () => P[codec + 'Slice'].call({}, 0, 2));
      t(codec + 'Write on {}', () => P[codec + 'Write'].call({}, 'a'));
      t(codec + 'Write on null, bad offset', () => P[codec + 'Write'].call(null, 'a', -1, 0));
      t(codec + 'Write(1n,-1)', () => Buffer.alloc(4)[codec + 'Write']('a', 1n, -1));
      t(codec + 'Slice empty', () => Buffer.alloc(0)[codec + 'Slice'](5));
    }

    t('Uint8Array', () => P.latin1Slice.call(new Uint8Array([104, 105]), 0, 2));
    t('DataView', () => P.utf8Slice.call(new DataView(new Uint8Array([104, 105]).buffer)));
    t('Uint16Array counts bytes', () => P.hexSlice.call(new Uint16Array([0x4142, 0x4344]), 1, 3));
    t('ArrayBuffer', () => P.latin1Slice.call(new ArrayBuffer(2), 0, 2));
  `,
};

export default c;
