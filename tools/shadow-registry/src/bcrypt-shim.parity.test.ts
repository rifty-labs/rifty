/**
 * The bcrypt shim over the pinned bcryptjs (as installed: `bcrypt.js` beside `bcryptjs@3.0.3`)
 * against the real native `bcrypt@6.0.0` on the host: same inputs, same hashes, same compare.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BCRYPT_SHIM } from './bcrypt-shim.ts';

type Data = string | Buffer;
type Callback<T> = (error: Error | null | undefined, value: T) => void;
interface Bcrypt {
  hashSync(data: Data, salt: string | number): string;
  hash(data: Data, salt: string | number): Promise<string>;
  hash(data: Data, salt: string | number, cb: Callback<string>): void;
  compareSync(data: Data, hash: string): boolean;
  compare(data: Data, hash: string): Promise<boolean>;
  compare(data: Data, hash: string, cb: Callback<boolean>): void;
}

const require = createRequire(import.meta.url);
const native = require('bcrypt') as Bcrypt;
function loadShim(from: NodeJS.Require): Bcrypt {
  const module = { exports: {} };
  new Function('require', 'module', 'exports', BCRYPT_SHIM)(from, module, module.exports);
  return module.exports as Bcrypt;
}
const shim = loadShim(require);
const viaCallback = <T>(start: (cb: Callback<T>) => void) =>
  new Promise<T>((resolve, reject) =>
    start((error, value) => (error ? reject(error) : resolve(value))),
  );

const SALTS = ['$2b$04$abcdefghijklmnopqrstuu', '$2a$04$abcdefghijklmnopqrstuu'];
const a = (n: number) => 'a'.repeat(n);
// bcrypt keys on at most 72 bytes: inputs on both sides of it, as text and as bytes.
const INPUTS: [string, Data][] = [
  ["'example'", 'example'],
  ["''", ''],
  ["'пароль'", 'пароль'],
  ["'a\\0b'", 'a\u0000b'],
  ['71 a', a(71)],
  ['72 a', a(72)],
  ['73 a', a(73)],
  ["71 a + 'é' (73 bytes)", `${a(71)}é`],
  ["Buffer 'example'", Buffer.from('example')],
  ['empty Buffer', Buffer.alloc(0)],
  ["sha256('example') digest", createHash('sha256').update('example').digest()],
  ["Buffer 'a\\0b'", Buffer.from('a\u0000b')],
  ['Buffer 71 a + 0xc3', Buffer.concat([Buffer.from(a(71)), Buffer.from([0xc3])])],
  ['Buffer 72 0xff', Buffer.alloc(72, 0xff)],
  ['Buffer 73 0xff', Buffer.alloc(73, 0xff)],
  ['Buffer 73 a', Buffer.from(a(73))],
];

describe('bcrypt shim vs native bcrypt 6.0.0', () => {
  it.each(INPUTS)('%s hashes to the same string', async (_, data) => {
    for (const salt of SALTS) {
      const hash = native.hashSync(data, salt);
      expect(shim.hashSync(data, salt)).toBe(hash);
      expect(await shim.hash(data, salt)).toBe(hash);
    }
  });

  it('every input compares against every hash as native does', async () => {
    const hashes = SALTS.flatMap((salt) => INPUTS.map(([, data]) => native.hashSync(data, salt)));
    const answers = async (b: Bcrypt) => {
      const rows: string[] = [];
      for (const [label, data] of INPUTS)
        for (const hash of hashes)
          rows.push(`${label} ${hash} ${b.compareSync(data, hash)} ${await b.compare(data, hash)}`);
      return rows;
    };
    expect(await answers(shim)).toEqual(await answers(native));
  });

  it.each(INPUTS)('%s with rounds gives a hash native accepts, and back', async (_, data) => {
    expect(native.compareSync(data, shim.hashSync(data, 4))).toBe(true);
    expect(await native.compare(data, await shim.hash(data, 4))).toBe(true);
    expect(shim.compareSync(data, native.hashSync(data, 4))).toBe(true);
  });

  // Every edge of native's key length: 72 bytes used, 8 bits kept for $2$ and $2a$ (its NUL counted), 16 bits
  // of the key stream. Unlike bytes: one byte repeated hides a wrong length.
  const LENGTHS = [
    0, 1, 71, 72, 73, 254, 255, 256, 257, 258, 326, 327, 328, 329, 400, 510, 511, 512, 513, 514,
    65535, 65536, 65537,
  ];
  it.each(['$2$', '$2a$', '$2b$'].flatMap((version) => LENGTHS.map((n) => [version, n] as const)))(
    'under %s a Buffer of %i unlike bytes hashes and compares as native',
    (version, length) => {
      const data = Buffer.from(Array.from({ length }, (_, i) => (i * 7 + 1) & 255));
      const hash = native.hashSync(data, `${version}04$abcdefghijklmnopqrstuu`);
      expect(shim.hashSync(data, `${version}04$abcdefghijklmnopqrstuu`)).toBe(hash);
      expect(native.compareSync(data, hash)).toBe(true);
      // bcryptjs takes no hash of 59 characters: a declared divergence (compat, `bcrypt`).
      expect(shim.compareSync(data, hash)).toBe(version !== '$2$');
    },
  );

  it.each([10, 300])(
    'a salt that is no string rejects over a Buffer of %i bytes',
    async (length) => {
      const salt = Object.create(null) as string;
      for (const b of [native, shim]) {
        await expect(b.hash(Buffer.alloc(length, 1), salt)).rejects.toThrow(Error);
        await expect(b.compare(Buffer.alloc(length, 1), salt)).rejects.toThrow(Error);
      }
    },
  );

  it.each<[string, Data]>([
    ['a string', 'example'],
    ['a Buffer', Buffer.from([0xff, 0, 0x80])],
  ])('%s hashes and compares through a callback', async (_, data) => {
    const salt = '$2b$04$abcdefghijklmnopqrstuu';
    const hash = await viaCallback<string>((cb) => native.hash(data, salt, cb));
    expect(await viaCallback<string>((cb) => shim.hash(data, salt, cb))).toBe(hash);
    expect(await viaCallback<boolean>((cb) => shim.compare(data, hash, cb))).toBe(true);
    expect(await viaCallback<boolean>((cb) => shim.compare('other', hash, cb))).toBe(false);
  });

  const ENCODER = 'function utf8Array(string) {';
  it.each([
    ['no', 'function toUtf8(string) {'],
    ['two', `${ENCODER} } ${ENCODER}`],
  ])('over a bcryptjs with %s such encoder a Buffer is refused by name', (_, encoder) => {
    const root = mkdtempSync(join(tmpdir(), 'bcrypt-shim-'));
    try {
      const dir = join(root, 'node_modules/bcryptjs');
      mkdirSync(dir, { recursive: true });
      const text = readFileSync(require.resolve('bcryptjs'), 'utf8');
      // The calls keep a function to call: only the declaration's text differs.
      const drifted = `${text.replace(ENCODER, encoder)}\n`.replaceAll(
        'passwordb = utf8Array(',
        encoder.startsWith(ENCODER) ? 'passwordb = utf8Array(' : 'passwordb = toUtf8(',
      );
      writeFileSync(join(dir, 'index.js'), drifted);
      const over = loadShim(createRequire(join(root, 'x.js')));
      const salt = '$2b$04$abcdefghijklmnopqrstuu';
      expect(() => over.hashSync(Buffer.from('a'), salt)).toThrow(
        expect.objectContaining({
          name: 'NotImplementedError',
          message: expect.stringContaining('shadow-registry.bcrypt.buffer'),
        }),
      );
      expect(over.hashSync('a', salt)).toBe(native.hashSync('a', salt));
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});
