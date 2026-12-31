// D15 out-of-scope probe: native bcrypt 6.0.0 vs the rifty shim over bcryptjs 3.0.3, on the host.
// Run from tools/shadow-registry: node --experimental-strip-types <this file>
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(`${process.cwd()}/x.js`);
const { BCRYPT_SHIM } = await import(pathToFileURL(`${process.cwd()}/src/bcrypt-shim.ts`).href);
const shim = { exports: {} };
new Function('require', 'module', 'exports', BCRYPT_SHIM)(require, shim, shim.exports);
const sides = { native: require('bcrypt'), shim: shim.exports };
const salt = (v) => `$2${v}$04$abcdefghijklmnopqrstuu`;
const rows = {
  'lone surrogate hashSync': (b) => b.hashSync('a\uD800b', salt('b')),
  'Uint8Array hashSync': (b) => b.hashSync(new Uint8Array([97]), salt('b')),
  'null hashSync': (b) => b.hashSync(null, salt('b')),
  'number compareSync': (b) =>
    b.compareSync(1, '$2b$04$abcdefghijklmnopqrstuuBcfC43gW7XKykLQ4PIy8EWeFUxWz0GK'),
  'bad salt hashSync': (b) => b.hashSync('a', 'no'),
  'lone surrogate == Buffer 61 EF BF BD 62': (b) =>
    b.hashSync('a\uD800b', salt('b')) ===
    b.hashSync(Buffer.from([0x61, 0xef, 0xbf, 0xbd, 0x62]), salt('b')),
  'lone surrogate == Buffer 61 ED A0 80 62': (b) =>
    b.hashSync('a\uD800b', salt('b')) ===
    b.hashSync(Buffer.from([0x61, 0xed, 0xa0, 0x80, 0x62]), salt('b')),
  'genSaltSync(4, a) prefix': (b) => b.genSaltSync(4, 'a').slice(0, 7),
  'genSaltSync(4, y) prefix': (b) => b.genSaltSync(4, 'y').slice(0, 7),
  "compareSync('a', shim's $2y$ hash)": (b) =>
    b.compareSync('a', '$2y$04$abcdefghijklmnopqrstuuMFdJu9yVgmagVAIC24fOZkaFqd3s9JC'),
  '$2y$ hashSync': (b) => b.hashSync('a', salt('y')),
  '$2a$ 255 bytes hashSync': (b) => b.hashSync('a'.repeat(255), salt('a')),
  '$2a$ 255 vs 254 bytes same hash': (b) =>
    b.hashSync('a'.repeat(255), salt('a')) === b.hashSync('a'.repeat(254), salt('a')),
};
for (const [name, run] of Object.entries(rows))
  for (const [side, b] of Object.entries(sides)) {
    let out;
    try {
      out = `ok ${run(b)}`;
    } catch (e) {
      out = `throws ${e.message}`;
    }
    console.log(`${name} | ${side} | ${out}`);
  }
