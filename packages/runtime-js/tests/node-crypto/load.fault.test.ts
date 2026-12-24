/**
 * The on-demand asset of `node:crypto`'s keys: what loads it, what a missing or broken file says,
 * and that the classes a program holds from before the load are Node's after it. Oracle: node:crypto.
 */
import * as native from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inherits } from 'node:util';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Load from '../../src/node-crypto/loaded';

const DIRECTORY_GLOBAL = '__RIFTY_ASSETS_URL';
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
  delete (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL];
});
/** Where the file is looked for, in a directory of the test's own. */
const publish = (name: string) => {
  const directory = join(dir, name);
  mkdirSync(directory);
  (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL] = directory;
  return join(directory, 'node-crypto.wasm');
};
const { privateKey: PEM, publicKey: PUBLIC_PEM } = native.generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const RSA = native
  .generateKeyPairSync('rsa', { modulusLength: 1024 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' });

const caught = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as NodeJS.ErrnoException;
  }
  throw new Error('did not throw');
};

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
    // openpgp (in pnpm) asks for these at load.
    const lists = [crypto.getCiphers(), crypto.getCurves(), crypto.getHashes()];
    expect(loaded()).toBe(false);
    crypto.createSecretKey(Buffer.from('k'));
    expect(loaded()).toBe(true);
    const real = load.loadedNodeCrypto() as unknown as Crypto;
    expect(lists).toEqual([real.getCiphers(), real.getCurves(), real.getHashes()]);
  });

  it('a missing file fails the call by URL, and the next call reads again', () => {
    const path = publish('late');
    expect(() => crypto.createPrivateKey(PEM)).toThrow(
      `rifty: node:crypto could not load node-crypto.wasm (${path}): ENOENT`,
    );
    expect(loaded()).toBe(false);
    writeFileSync(path, readFileSync(ASSET));
    expect(crypto.createPrivateKey(PEM).asymmetricKeyType).toBe('ec');
  });

  it.each([
    ['an HTML fallback page', Buffer.from('<!doctype html>')],
    ['a cut file', readFileSync(ASSET).subarray(0, 100_000)],
    ['a module without the library', Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])],
  ])('%s fails the call by URL', (name, bytes) => {
    const path = publish(name);
    writeFileSync(path, bytes);
    expect(() => crypto.sign('sha256', Buffer.from('a'), PEM)).toThrow(
      `rifty: node:crypto could not load node-crypto.wasm (${path}): `,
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
    const mine = caught(() => crypto.createPrivateKey('not a key'));
    const theirs = caught(() => native.createPrivateKey('not a key'));
    expect({ ...mine, message: mine.message }).toEqual({ ...theirs, message: theirs.message });
    expect(mine.stack).not.toContain('wasm-function');
  });

  // What a program gives a call must not end the module for the calls after it.
  it("a transferred or shrunk buffer and the 'buffer' encoding are Node's, and so is the next call", () => {
    const run = (c: Crypto) => {
      const gone = new Uint8Array(8);
      const goneView = new DataView(gone.buffer);
      structuredClone(gone.buffer, { transfer: [gone.buffer] });
      const resizable = new ArrayBuffer(8, { maxByteLength: 8 });
      const outside = [new Uint8Array(resizable, 4, 4), new DataView(resizable, 4, 4)];
      resizable.resize(2);
      const verify = (update: (verifier: native.Verify) => void, signed: string) => {
        const verifier = c.createVerify('sha256');
        update(verifier);
        return verifier.verify(PUBLIC_PEM, native.sign('sha256', Buffer.from(signed), PEM));
      };
      return [
        ...[gone, gone.buffer, goneView, ...outside].map((bytes) => [
          c.createSecretKey(bytes as never).symmetricKeySize,
          c.timingSafeEqual(bytes, new Uint8Array(0)),
        ]),
        c.verify('sha256', gone, PUBLIC_PEM, native.sign('sha256', Buffer.alloc(0), PEM)),
        verify((verifier) => verifier.update('aé', 'buffer' as never), 'aé'),
        c.createPrivateKey(PEM).type,
      ];
    };
    expect(run(crypto)).toEqual(run(native));
  });

  it.each([
    ['returns the frames', (_error: Error, frames: NodeJS.CallSite[]) => frames],
    [
      'throws',
      () => {
        throw new Error('mine');
      },
    ],
  ])(
    'an Error.prepareStackTrace that %s keeps an OpenSSL error and the next call',
    (_name, hook) => {
      const run = (c: Crypto) => {
        const { prepareStackTrace } = Error;
        Error.prepareStackTrace = hook;
        try {
          return [caught(() => c.createPrivateKey('not a key')).code, c.createPrivateKey(PEM).type];
        } finally {
          Error.prepareStackTrace = prepareStackTrace;
        }
      };
      expect(run(crypto)).toEqual(run(native));
    },
  );

  it("a transferred buffer given to a hash, an HMAC, ECDH or RSA is Node's empty one", () => {
    const run = (c: Crypto) => {
      const gone = new Uint8Array(4);
      structuredClone(gone.buffer, { transfer: [gone.buffer] });
      const ecdh = c.createECDH('prime256v1');
      ecdh.setPrivateKey(Buffer.alloc(32, 1));
      return [
        c.createHash('sha256').update(gone).digest('hex'),
        c.createHash('sha3-256').update(gone).digest('hex'),
        c.createHmac('sha512', gone).update(gone).digest('hex'),
        c.createHmac('sha3-512', gone.buffer).update(gone).digest('hex'),
        c.hash('md5', gone),
        caught(() => ecdh.computeSecret(gone)).message,
        caught(() => c.createDiffieHellman(gone).getPrime('hex')).message,
        c.privateDecrypt(RSA, c.publicEncrypt(RSA, gone)).length,
      ];
    };
    expect(run(crypto)).toEqual(run(native));
  });

  it("an argument that throws when read as a number reaches the caller as Node's; the next call runs", () => {
    const run = (c: Crypto) => {
      const gone = new Uint8Array(4); // its join, so its ToNumber, throws
      structuredClone(gone.buffer, { transfer: [gone.buffer] });
      const mine = () => {
        throw new Error('mine');
      };
      const paddings = [{ valueOf: mine }, gone, Symbol('s'), 1n] as unknown as number[];
      return [
        ...paddings.map(
          (padding) =>
            caught(() => c.publicEncrypt({ key: RSA, padding }, Buffer.alloc(1))).message,
        ),
        c.publicEncrypt(RSA, Buffer.alloc(1)).length,
      ];
    };
    expect(run(crypto)).toEqual(run(native));
  });

  it(
    'a digest too long for a string fails its call; the next call runs',
    { timeout: 60_000 },
    () => {
      const long = { outputLength: 2 ** 29, outputEncoding: 'latin1' };
      const oneShot = crypto.hash as unknown as (
        name: string,
        data: string,
        options: object,
      ) => string;
      expect(caught(() => oneShot('shake128', 'x', long)).name).toMatch(/Error$/u); // Node: ERR_STRING_TOO_LONG
      expect(oneShot('shake128', 'x', { outputLength: 4 })).toBe(
        native.createHash('shake128', { outputLength: 4 }).update('x').digest('hex'),
      );
    },
  );

  it("a process.emitWarning that throws reaches the caller as Node's; the next call runs", async () => {
    const { riftyProcess } = await import('../../src/builtins/process');
    const key = Buffer.alloc(32);
    const run = (c: Crypto, host: { emitWarning: unknown }) => {
      const { emitWarning } = host;
      host.emitWarning = () => {
        throw new Error('mine');
      };
      try {
        const short = () =>
          c.createDecipheriv('aes-256-gcm', key, key).setAuthTag(Buffer.alloc(12));
        return [caught(short).message, c.createPrivateKey(PEM).type];
      } finally {
        host.emitWarning = emitWarning;
      }
    };
    const mine = run(crypto, riftyProcess as unknown as { emitWarning: unknown });
    expect(mine).toEqual(['mine', 'private']);
    expect(mine).toEqual(run(native, process));
  });

  it("a transferred buffer given to a cipher, scrypt, pbkdf2 or hkdf is Node's empty one", () => {
    const run = (c: Crypto) => {
      const gone = new Uint8Array(8);
      structuredClone(gone.buffer, { transfer: [gone.buffer] });
      const cipher = c.createCipheriv('aes-256-gcm', Buffer.alloc(32), Buffer.alloc(12));
      cipher.setAAD(gone);
      return [
        cipher.update(gone, undefined, 'hex') +
          cipher.final('hex') +
          cipher.getAuthTag().toString('hex'),
        c.scryptSync(gone, gone, 8, { N: 16 }).toString('hex'),
        c.pbkdf2Sync(gone, gone, 1, 8, 'sha256').toString('hex'),
        Buffer.from(c.hkdfSync('sha256', gone, gone, gone, 8)).toString('hex'),
        caught(() => c.createCipheriv('aes-256-cbc', gone, gone)).message,
      ];
    };
    expect(run(crypto)).toEqual(run(native));
  });

  it('the clock, the random numbers and the bytes are not read through what a program replaced', () => {
    class Bytes extends Uint8Array {
      override get buffer(): never {
        throw new TypeError('mine');
      }
    }
    class Data extends DataView {
      override get byteOffset(): never {
        throw new Error('mine');
      }
    }
    const run = (c: Crypto) => {
      const random = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(() => {
        throw new Error('mine');
      });
      const now = vi.spyOn(Date, 'now').mockReturnValue(0.5);
      try {
        const data = new Data(new ArrayBuffer(3));
        return [
          c.verify('sha256', data, PUBLIC_PEM, c.sign('sha256', data, PEM)),
          c
            .createSecretKey(new Bytes([1, 2, 3]))
            .export()
            .toString('hex'),
          c.timingSafeEqual(new Bytes([1, 2, 3]), new Uint8Array([1, 2, 3])),
          random.mock.calls.length,
          now.mock.calls.length,
        ];
      } finally {
        random.mockRestore();
        now.mockRestore();
      }
    };
    expect(run(crypto)).toEqual(run(native));
  });

  it('fake timers installed before the first call, and again before a later one, change nothing', async () => {
    const run = async (c: Crypto) => {
      const data = Buffer.from('a');
      const signature = await new Promise<Buffer>((resolve, reject) => {
        c.sign('sha256', data, PEM, (error, value) => (error ? reject(error) : resolve(value)));
      });
      const verified = await new Promise((resolve, reject) => {
        c.verify('sha256', data, PUBLIC_PEM, signature, (error, value) =>
          error ? reject(error) : resolve(value),
        );
      });
      return [Date.now(), native.verify('sha256', data, PUBLIC_PEM, signature), verified];
    };
    expect(loaded()).toBe(false);
    for (const now of [0, 5e12]) {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'setInterval', 'setImmediate', 'Date', 'performance'],
        now,
      });
      try {
        expect(await run(crypto)).toEqual(await run(native));
      } finally {
        vi.useRealTimers();
      }
    }
    expect(loaded()).toBe(true);
  });

  it('argument errors name what Node’s source names', () => {
    for (const name of ['createPrivateKey', 'createPublicKey'] as const)
      expect(caught(() => crypto[name](null as never)).message).toBe(
        caught(() => native[name](null as never)).message,
      );
  });

  it('Sign.call(this) and Verify.call(this) fill the object they are given', () => {
    for (const Class of [crypto.Sign, crypto.Verify] as unknown as (typeof native.Sign)[]) {
      function Legacy(this: object) {
        (Class as unknown as (algorithm: string) => void).call(this, 'sha256');
      }
      inherits(Legacy, Class);
      const made = new (Legacy as unknown as new () => native.Sign)();
      expect(made.update('a')).toBe(made);
    }
  });

  it('two realms sign with their own random numbers', async () => {
    const options = { key: PEM, dsaEncoding: 'ieee-p1363' } as const;
    // `r`, the first half, depends on the random number alone.
    const r = () => crypto.sign('sha256', Buffer.from('a'), options).toString('hex', 0, 32);
    const first = r();
    vi.resetModules();
    crypto = (await import('../../src/builtins/crypto')).default as unknown as Crypto;
    expect(r()).not.toBe(first);
  });

  it('a job and a collected key give their memory back', { timeout: 30_000 }, async () => {
    const { Instance } = WebAssembly;
    let memory = undefined as unknown as WebAssembly.Memory;
    WebAssembly.Instance = class extends Instance {
      constructor(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
        super(module, imports);
        memory = this.exports.memory as WebAssembly.Memory;
      }
    };
    const mebibyte = new Uint8Array(2 ** 20);
    try {
      crypto.createSecretKey(mebibyte);
    } finally {
      WebAssembly.Instance = Instance;
    }
    const held = () => Math.round(memory.buffer.byteLength / 2 ** 20);
    for (let i = 0; i < 40; i++) crypto.verify('sha256', mebibyte, PUBLIC_PEM, Buffer.alloc(8));
    expect(held()).toBeLessThan(20);
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    for (let i = 0; i < 40; i++) {
      crypto.createSecretKey(mebibyte);
      if (i % 4 === 3) {
        gc();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
    expect(held()).toBeLessThan(28);
  });
});
