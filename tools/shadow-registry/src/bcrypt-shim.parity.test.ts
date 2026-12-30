/**
 * The bcrypt shim over the pinned bcryptjs (as installed: `bcrypt.js` beside `bcryptjs@3.0.3`)
 * against the real native `bcrypt@6.0.0` on the host: same inputs, same hashes, same compare.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { BCRYPT_SHIM } from './bcrypt-shim.ts';

type Data = string | Buffer;
interface Bcrypt {
  hashSync(data: Data, salt: string | number): string;
  hash(data: Data, salt: string | number): Promise<string>;
  compareSync(data: Data, hash: string): boolean;
  compare(data: Data, hash: string): Promise<boolean>;
}

const require = createRequire(import.meta.url);
const native = require('bcrypt') as Bcrypt;
const shimModule = { exports: {} };
new Function('require', 'module', 'exports', BCRYPT_SHIM)(require, shimModule, shimModule.exports);
const shim = shimModule.exports as Bcrypt;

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
});
