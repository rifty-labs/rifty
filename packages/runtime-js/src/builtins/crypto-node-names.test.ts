// Every name Node v24.16.0's `node:crypto` exports links in rifty (pnpm 11.25+ links
// `createPrivateKey, createPublicKey, KeyObject, sign, verify` at load); one rifty does not implement
// is a function that throws `NotImplementedError('crypto.<name>')` called or constructed. Rifty
// ceiling contract: Node runs the crypto these names stand for.
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createModuleLoader } from '../module-loader/loader.ts';
import { ensureRuntimeJsBuiltinsRegistered, loadBuiltin } from './index.ts';

ensureRuntimeJsBuiltinsRegistered();

const FROM = '/work/main.js';
const node = process.getBuiltinModule('node:crypto') as unknown as Record<string, unknown>;
/** Node v24.16.0's names rifty has no implementation of (compat `crypto.md`). */
const LOUD =
  'argon2 argon2Sync checkPrime checkPrimeSync createCipheriv createDecipheriv createDiffieHellman createDiffieHellmanGroup createECDH createPrivateKey createPublicKey createSecretKey createSign createVerify diffieHellman generatePrime generatePrimeSync getCipherInfo getDiffieHellman hkdf hkdfSync pbkdf2 pbkdf2Sync generateKeyPair generateKeyPairSync generateKey generateKeySync privateDecrypt privateEncrypt publicDecrypt publicEncrypt randomUUIDv7 scrypt scryptSync sign setEngine setFips verify encapsulate decapsulate Certificate Cipheriv Decipheriv DiffieHellman DiffieHellmanGroup ECDH KeyObject Sign Verify X509Certificate secureHeapUsed'.split(
    ' ',
  );

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('did not throw');
}

const named = (name: string) =>
  expect.objectContaining({
    name: 'NotImplementedError',
    feature: `crypto.${name}`,
    message: `Not implemented: crypto.${name} (rifty's node:crypto is a sync hash and random subset)`,
  });

describe("node:crypto links Node's names", () => {
  const crypto = loadBuiltin('node:crypto') as Record<string, unknown>;

  it('has every name Node exports, enumerable', () => {
    expect(process.version).toBe('v24.16.0');
    const keys = Object.keys(crypto);
    expect(Object.keys(node).filter((name) => !keys.includes(name))).toEqual([]);
    for (const name of LOUD) expect(Object.keys(node)).toContain(name);
  });

  it('a name rifty does not implement throws by name, called or constructed', () => {
    for (const name of LOUD) {
      const member = crypto[name] as (...args: unknown[]) => unknown;
      expect(typeof member, name).toBe('function');
      expect(typeof node[name], name).toBe('function');
      expect(member.name).toBe(name);
      expect(
        thrown(() => member('x')),
        name,
      ).toEqual(named(name));
      expect(
        thrown(() => Reflect.construct(member, ['x'])),
        name,
      ).toEqual(named(name));
      // `instanceof` answers: no rifty value is a KeyObject (pnpm: `key instanceof KeyObject`).
      expect({} instanceof member).toBe(false);
      expect(Object.getOwnPropertyDescriptor(crypto, name)).toMatchObject({
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
  });

  it('getFips() is 0, as Node without a FIPS provider', () => {
    expect((crypto.getFips as () => number)()).toBe(0);
  });

  // As `getCiphers()`: the list of what rifty implements (Node: OpenSSL's). openpgp 6.3.3 reads
  // it at load and uses its own JS curves for any curve the list lacks.
  it('getCurves() lists no curve: rifty has no ECDH/ECDSA', () => {
    expect((crypto.getCurves as () => string[])()).toEqual([]);
    expect((crypto.getCiphers as () => string[])()).toEqual([]);
  });

  it("pnpm 11.29.1's static import links; using a name throws by name", async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/package.json': '{}',
      '/work/pnpr.mjs': `
        import { createHash, createPrivateKey, createPublicKey, KeyObject, sign, verify } from 'node:crypto';
        export const linked = [createHash, createPrivateKey, createPublicKey, KeyObject, sign, verify].map((f) => typeof f);
        export const isKey = ({}) instanceof KeyObject;
        export const use = () => createPrivateKey('pem');
      `,
      '/work/all.mjs': `import { ${Object.keys(node).join(', ')} } from 'node:crypto';\nexport default ${Object.keys(node).length};`,
    });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    const pnpr = (await loader.import('./pnpr.mjs', FROM)) as {
      linked: string[];
      isKey: boolean;
      use: () => unknown;
    };
    expect(pnpr.linked).toEqual(Array(6).fill('function'));
    expect(pnpr.isKey).toBe(false);
    expect(thrown(pnpr.use)).toEqual(named('createPrivateKey'));
    expect(await loader.import('./all.mjs', FROM)).toMatchObject({ default: 70 });
  });
});
