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
const MIB128 = 128 * 2 ** 20;
const HASH = '$2b$04$abcdefghijklmnopqrstuuMFdJu9yVgmagVAIC24fOZkaFqd3s9JC';
const unlike = (n) =>
  Array.from({ length: n }, (_, i) => String.fromCharCode(33 + (i % 90))).join('');
const called = (start) =>
  new Promise((resolve) => {
    const late = setTimeout(resolve, 500, 'callback never called');
    try {
      const result = start((e) => {
        clearTimeout(late);
        resolve(`callback(${e?.message})`);
      });
      result?.catch(() => {});
    } catch (e) {
      clearTimeout(late);
      resolve(`throw at the call: ${e.message}`);
    }
  });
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
  '$2a$ 254 unlike chars hashSync': (b) => b.hashSync(unlike(254), salt('a')),
  '$2a$ 255 unlike chars hashSync': (b) => b.hashSync(unlike(255), salt('a')),
  '$2a$ 255 unlike bytes hashSync': (b) => b.hashSync(Buffer.from(unlike(255)), salt('a')),
  "compareSync('a', 60 x)": (b) => b.compareSync('a', 'x'.repeat(60)),
  "compare('a', 60 x)": (b) => b.compare('a', 'x'.repeat(60)),
  "compareSync('a', $2x$ hash)": (b) => b.compareSync('a', HASH.replace('$2b', '$2x')),
  "compareSync('a', its $2$ hash)": (b) =>
    b.compareSync('a', sides.native.hashSync('a', '$2$04$abcdefghijklmnopqrstuu')),
  "hashSync('a')": (b) => b.hashSync('a').slice(0, 7),
  "hash('a', cb)": (b) => called((cb) => b.hash('a', cb)),
  "compare('a', cb)": (b) => called((cb) => b.compare('a', cb)),
  "hash('a', salt, 5)": (b) => b.hash('a', salt('b'), 5),
  'genSaltSync(4.5)': (b) => b.genSaltSync(4.5).slice(0, -22),
  "hashSync('a', 4.5)": (b) => b.hashSync('a', 4.5).slice(0, 7),
  'genSaltSync(-1)': (b) => b.genSaltSync(-1).slice(0, 7),
  "hashSync('a', -1)": (b) => b.hashSync('a', -1).slice(0, 7),
  'genSaltSync(Infinity)': (b) => b.genSaltSync(Number.POSITIVE_INFINITY).slice(0, 7),
  "genSalt(4, 'a')": (b) => b.genSalt(4, 'a').then((s) => s.slice(0, 7)),
  "genSalt('4')": (b) => b.genSalt('4'),
  'genSalt(null)': (b) => b.genSalt(null).then((s) => s.slice(0, 7)),
  "hashSync('a', $2b$0a$ salt)": (b) => b.hashSync('a', '$2b$0a$abcdefghijklmnopqrstuu'),
  "hashSync('a', salt not base64)": (b) =>
    b.hashSync('a', '$2b$04$a*cdefghijklmnopqrstuu').slice(0, 7),
  "getRounds('no')": (b) => b.getRounds('no'),
  "getRounds('$2b$00$')": (b) => b.getRounds('$2b$00$'),
  "genSalt('4', cb)": (b) => called((cb) => b.genSalt('4', cb)),
  '$2$ 256 unlike chars hashSync': (b) => b.hashSync(unlike(256), '$2$04$abcdefghijklmnopqrstuu'),
  '$2$ 256 unlike bytes hashSync': (b) =>
    b.hashSync(Buffer.from(unlike(256)), '$2$04$abcdefghijklmnopqrstuu'),
  '$1$ hashSync': (b) => b.hashSync('a', '$1$04$abcdefghijklmnopqrstuu'),
  'hash(buffer, 4), the buffer then changed: hash of': (b) => {
    const data = Buffer.from('a');
    const hash = b.hash(data, 4);
    data[0] = 98;
    return hash.then((h) => (sides.native.compareSync('a', h) ? 'a' : 'b'));
  },
  'genSaltSync(260)': (b) => b.genSaltSync(260).slice(0, 7),
  'genSaltSync(287)': (b) => b.genSaltSync(287).slice(0, 7),
  "hashSync('a', $2b$4a$ salt)": (b) => b.hashSync('a', '$2b$4a$abcdefghijklmnopqrstuu'),
  "compareSync('a', its $2b$ hash + NUL x)": (b) => b.compareSync('a', `${HASH}\0x`),
  '$2b$ 128 MiB - 1 Buffer hashSync': (b) => b.hashSync(Buffer.alloc(MIB128 - 1, 7), salt('b')),
  '$2b$ 128 MiB Buffer hashSync': (b) => b.hashSync(Buffer.alloc(MIB128, 7), salt('b')),
  '128 MiB Buffer hashSync, 4 rounds': (b) => b.hashSync(Buffer.alloc(MIB128, 7), 4).slice(0, 7),
  '128 MiB Buffer compareSync': (b) => b.compareSync(Buffer.alloc(MIB128, 7), HASH),
  '$2a$ 128 MiB Buffer hashSync': (b) => b.hashSync(Buffer.alloc(MIB128, 7), salt('a')),
  '$2b$ 128 MiB - 1 string hashSync': (b) => b.hashSync('a'.repeat(MIB128 - 1), salt('b')),
  '$2b$ 128 MiB string hashSync': (b) => b.hashSync('a'.repeat(MIB128), salt('b')),
  // The shim runs 2^31 rounds: not run here.
  "compareSync('a', $2b$31$ hash)": (b) =>
    b === sides.native ? b.compareSync('a', HASH.replace('$04$', '$31$')) : 'not run, 2^31 rounds',
  "hashSync('a', 32)": (b) => (b === sides.native ? b.hashSync('a', 32) : 'not run, 2^31 rounds'),
  "hashSync('a', 260)": (b) =>
    b === sides.native ? b.hashSync('a', 260).slice(0, 7) : 'not run, 2^31 rounds',
};
// A refusal is told from a rejection: only the first throws at the call.
for (const [name, run] of Object.entries(rows))
  for (const [side, b] of Object.entries(sides)) {
    let out;
    try {
      const answer = run(b);
      out =
        answer instanceof Promise
          ? await answer.then(
              (v) => `resolves ${v}`,
              (e) => `rejects ${e.message}`,
            )
          : `ok ${answer}`;
    } catch (e) {
      out = `throws ${e.message}`;
    }
    console.log(`${name} | ${side} | ${out}`);
  }
