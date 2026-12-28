import type { ParityCase } from '../../src/types.ts';

// A string's bytes: one or two a character, at an even offset, at every length where the writer changes
// its way (the length's own bytes, a long string, a grown buffer).
const c: ParityCase = {
  code: `
const v8 = require('node:v8');
const { createHash } = require('node:crypto');
const fill = {
  ascii: (n) => 'a'.repeat(n),
  nul: (n) => '\\0'.repeat(n),
  latin1: (n) => '\\xff'.repeat(n),
  'latin1 last': (n) => ('b'.repeat(n) + '\\x80').slice(-n),
  'latin1 first': (n) => ('\\xe9' + 'c'.repeat(n)).slice(0, n),
  'two bytes': (n) => '\\u0100'.repeat(n),
  'two bytes last': (n) => 'd'.repeat(n - 1) + '\\u044f',
  'two bytes first': (n) => '\\u044f' + 'e'.repeat(n - 1),
  'latin1, then two bytes': (n) => '\\xe9'.repeat(n - 1) + '\\u20ac',
  pairs: (n) => '\\ud83d\\ude00'.repeat(n).slice(0, n),
  'two bytes inside': (n) => ('h'.repeat(n >> 1) + '\\u044f' + 'i'.repeat(n >> 1)).slice(0, n),
  'latin1 inside': (n) => ('j'.repeat(n >> 1) + '\\xe9' + 'k'.repeat(n >> 1)).slice(0, n),
  'pairs at odd places': (n) => ('l' + '\\ud83d\\ude00'.repeat(n)).slice(0, n),
  'lone high': (n) => 'f'.repeat(n - 1) + '\\ud800',
  'lone low': (n) => '\\udfff' + 'g'.repeat(n - 1),
};
const lengths = [1, 2, 3, 63, 64, 65, 126, 127, 128, 129, 255, 256, 257, 511, 512, 513, 1023, 1024, 1025, 1535, 1536, 1537, 1538, 4096, 8191, 8192, 8193, 16383, 16384, 40000];
for (const [name, make] of Object.entries(fill)) {
  for (const before of ['', 'x', 'xy']) {
    const out = [];
    for (const n of lengths) {
      const value = [before, make(n), before];
      const bytes = v8.serialize(value);
      const back = v8.deserialize(bytes);
      if (back[1] !== value[1] || back[2] !== before) throw new Error(name + ' ' + n);
      out.push(bytes.length + ':' + createHash('sha1').update(bytes).digest('hex').slice(0, 10));
    }
    console.log(name, before.length, out.join(' '));
  }
}
// Keys go the same way.
console.log(v8.serialize({ '': 1, k: 2, '\\xe9': 3, '\\u044f': 4, ['l'.repeat(70)]: 5 }).toString('hex'));
console.log(v8.serialize([/\\u044f\\xe9/u, Object('\\ud800'), new Map([['\\u20ac', '']])]).toString('hex'));
`,
};
export default c;
