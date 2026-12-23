/**
 * The on-demand asset of `node:crypto`'s keys: what loads it, what a missing or broken file says,
 * and that the classes a program holds from before the load are Node's after it. Oracle: node:crypto.
 */
import * as native from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Load from '../../src/node-crypto/loaded';

const URL_GLOBAL = '__RIFTY_NODE_CRYPTO_WASM_URL';
const ASSET = fileURLToPath(
  new URL('../../src/node-crypto/generated/node-crypto.wasm', import.meta.url),
);
const dir = mkdtempSync(join(tmpdir(), 'node-crypto-load-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Crypto = typeof native;
let crypto: Crypto;
let load: typeof Load;
const loaded = () => load.loadedNodeCrypto() !== undefined;
beforeEach(async () => {
  vi.resetModules(); // a program's realm: nothing loaded yet
  crypto = (await import('../../src/builtins/crypto')).default as unknown as Crypto;
  load = await import('../../src/node-crypto/loaded');
});
afterEach(() => {
  delete (globalThis as Record<string, unknown>)[URL_GLOBAL];
});
const publish = (url: string) => {
  (globalThis as Record<string, unknown>)[URL_GLOBAL] = url;
};
const { privateKey: PEM, publicKey: PUBLIC_PEM } = native.generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

describe('node-crypto.wasm', () => {
  it('is not loaded by reads, hashes, random bytes or a string-keyed HMAC', () => {
    const { KeyObject, sign, createPrivateKey, ...rest } = crypto;
    expect([typeof KeyObject, typeof sign, typeof createPrivateKey]).toEqual(
      Array(3).fill('function'),
    );
    expect(Object.keys(rest)).toContain('createVerify');
    crypto.createHash('sha256').update('a').digest();
    crypto.createHmac('sha256', 'k').update('a').digest();
    crypto.timingSafeEqual(crypto.randomBytes(8), crypto.randomBytes(8));
    expect(() => crypto.createHmac('sha256', {} as never)).toThrow(/"key" argument/);
    // openpgp (in pnpm) asks for the ciphers at load.
    const ciphers = crypto.getCiphers();
    expect(loaded()).toBe(false);
    crypto.createSecretKey(Buffer.from('k'));
    expect(loaded()).toBe(true);
    expect(ciphers).toEqual((load.loadedNodeCrypto() as unknown as Crypto).getCiphers());
  });

  it('a missing file fails the call by URL, and the next call reads again', () => {
    const path = join(dir, 'late.wasm');
    publish(path);
    expect(() => crypto.createPrivateKey(PEM)).toThrow(
      `rifty: node:crypto could not load ${path}: ENOENT`,
    );
    expect(loaded()).toBe(false);
    writeFileSync(path, readFileSync(ASSET));
    expect(crypto.createPrivateKey(PEM).asymmetricKeyType).toBe('ec');
  });

  it.each([
    ['an HTML fallback page', Buffer.from('<!doctype html>')],
    ['a cut file', readFileSync(ASSET).subarray(0, 100_000)],
    ['a module without the library', Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])],
  ])('%s fails the call by URL', (_name, bytes) => {
    const path = join(dir, 'bad.wasm');
    writeFileSync(path, bytes);
    publish(path);
    expect(() => crypto.sign('sha256', Buffer.from('a'), PEM)).toThrow(
      `rifty: node:crypto could not load ${path}: `,
    );
    expect(loaded()).toBe(false);
  });

  it('classes taken before the load are the ones its objects have', () => {
    const { KeyObject, Sign, Verify } = crypto;
    const signPrototype = Sign.prototype;
    const key = crypto.createPrivateKey(PEM);
    const signer = crypto.createSign('sha256');
    expect(key).toBeInstanceOf(KeyObject);
    expect(signer).toBeInstanceOf(Sign);
    expect(signer.constructor).toBe(Sign);
    expect(Object.getPrototypeOf(signer)).toBe(signPrototype);
    expect(crypto.createVerify('sha256')).toBeInstanceOf(Verify);
    expect(crypto.createPublicKey(key)).toBeInstanceOf(KeyObject);
  });

  it('signs for Node, verifies Node, and keys an HMAC with a KeyObject', () => {
    const data = Buffer.from('payload');
    expect(native.verify('sha256', data, PUBLIC_PEM, crypto.sign('sha256', data, PEM))).toBe(true);
    expect(crypto.verify('sha256', data, PUBLIC_PEM, native.sign('sha256', data, PEM))).toBe(true);
    const secret = crypto.createSecretKey(Buffer.from('k'));
    expect(crypto.createHmac('sha256', secret).update(data).digest('hex')).toBe(
      native.createHmac('sha256', 'k').update(data).digest('hex'),
    );
    expect(() => crypto.createHmac('sha256', crypto.createPrivateKey(PEM))).toThrow(
      'Invalid key object type private, expected secret.',
    );
  });

  it('util.isDeepStrictEqual compares KeyObjects by key', async () => {
    const { isDeepStrictEqual } = (await import('../../src/builtins/util')).default;
    const key = (text: string) => crypto.createSecretKey(Buffer.from(text));
    expect(isDeepStrictEqual(key('a'), key('a'))).toBe(true);
    expect(isDeepStrictEqual(key('a'), key('b'))).toBe(false);
  });

  it('an OpenSSL error is Node’s, its stack without wasm frames', () => {
    const caught = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return error as NodeJS.ErrnoException;
      }
      throw new Error('did not throw');
    };
    const mine = caught(() => crypto.createPrivateKey('not a key'));
    const theirs = caught(() => native.createPrivateKey('not a key'));
    expect({ ...mine, message: mine.message }).toEqual({ ...theirs, message: theirs.message });
    expect(mine.stack).not.toContain('wasm');
  });
});
