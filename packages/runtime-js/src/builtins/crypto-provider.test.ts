// ADR-0623: pnpm 11.25+ links `createPrivateKey, createPublicKey, KeyObject, sign, verify` from
// `node:crypto` at load. Each links; one rifty lacks stays absent from the module object (presence
// checks see what they saw before: node-forge, public-encrypt fall back to their JS) and its binding
// reads `undefined`, as the property. `getFips()`/`getCurves()` are real values.
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createModuleLoader } from '../module-loader/loader.ts';
import { ensureRuntimeJsBuiltinsRegistered, loadBuiltin } from './index.ts';

ensureRuntimeJsBuiltinsRegistered();

describe('node:crypto', () => {
  const crypto = loadBuiltin('node:crypto') as Record<string, unknown>;

  it('getFips() is 0, as Node without a FIPS provider', () => {
    expect((crypto.getFips as () => number)()).toBe(0);
  });

  // As `getCiphers()`: the list of what rifty implements (Node: OpenSSL's). openpgp 6.3.3 calls it
  // at load and uses its own JS curves for any curve the list lacks.
  it('getCurves() lists no curve: rifty has no ECDH/ECDSA', () => {
    expect((crypto.getCurves as () => string[])()).toEqual([]);
    expect((crypto.getCiphers as () => string[])()).toEqual([]);
  });

  it("pnpm 11.29.1's static import links; a name rifty lacks is undefined, as its property", async () => {
    for (const name of ['createPrivateKey', 'KeyObject', 'pbkdf2Sync', 'generateKeyPairSync'])
      expect(Object.hasOwn(crypto, name), name).toBe(false);
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/package.json': '{}',
      '/work/pnpr.mjs': `
        import crypto, { createHash, createPrivateKey, createPublicKey, KeyObject, sign, verify } from 'node:crypto';
        import * as ns from 'node:crypto';
        export const linked = [createHash, createPrivateKey, createPublicKey, KeyObject, sign, verify].map((f) => typeof f);
        export const same = [createPrivateKey === crypto.createPrivateKey, ns.KeyObject === crypto.KeyObject];
        export const use = () => createPrivateKey('pem');
      `,
    });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    const pnpr = (await loader.import('./pnpr.mjs', '/work/main.js')) as {
      linked: string[];
      same: boolean[];
      use: () => unknown;
    };
    expect(pnpr.linked).toEqual(['function', ...Array(5).fill('undefined')]);
    expect(pnpr.same).toEqual([true, true]);
    expect(pnpr.use).toThrow(TypeError);
  });
});
