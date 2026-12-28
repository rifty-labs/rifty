// ADR-0623: a static import from `node:crypto` links every name Node has. One rifty lacks stays
// absent from the module object (presence checks see what they saw before: node-forge, public-encrypt
// fall back to their JS) and its binding reads `undefined`, as the property. pnpm 11.25+ links
// `createPrivateKey, createPublicKey, KeyObject, sign, verify` at load and calls none: linking them
// must not load `node-crypto.wasm` (ADR-0630).
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createModuleLoader } from '../module-loader/loader.ts';
import { loadedNodeCrypto } from '../node-crypto/loaded.ts';
import { ensureRuntimeJsBuiltinsRegistered, loadBuiltin } from './index.ts';

ensureRuntimeJsBuiltinsRegistered();

describe('node:crypto', () => {
  const crypto = loadBuiltin('node:crypto') as Record<string, unknown>;

  it('getFips() is 0, as Node without a FIPS provider', () => {
    expect((crypto.getFips as () => number)()).toBe(0);
  });

  // Vite, Next and Nuxt read a certificate with it and check for no class (scan of 13 000 archives).
  it('X509Certificate is a class that refuses by name as it is made', () => {
    const X509Certificate = crypto.X509Certificate as new (cert: unknown) => object;
    expect([X509Certificate.name, X509Certificate.length]).toEqual(['X509Certificate', 1]);
    expect(() => new X509Certificate('pem')).toThrow('Not implemented: crypto.X509Certificate');
  });

  it("pnpm 11.29.1's static import links and loads nothing; a name rifty lacks is undefined", async () => {
    expect(Object.hasOwn(crypto, 'checkPrimeSync')).toBe(false);
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/package.json': '{}',
      '/work/pnpr.mjs': `
        import crypto, { createPrivateKey, createPublicKey, KeyObject, sign, verify, checkPrimeSync } from 'node:crypto';
        import * as ns from 'node:crypto';
        export const linked = [createPrivateKey, createPublicKey, KeyObject, sign, verify, checkPrimeSync].map((f) => typeof f);
        export const same = [createPrivateKey === crypto.createPrivateKey, ns.KeyObject === crypto.KeyObject];
        export const use = () => createPrivateKey('pem');
        export const lacking = () => checkPrimeSync(7n);
      `,
    });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    const pnpr = (await loader.import('./pnpr.mjs', '/work/main.js')) as {
      linked: string[];
      same: boolean[];
      use: () => unknown;
      lacking: () => unknown;
    };
    expect(pnpr.linked).toEqual([...Array(5).fill('function'), 'undefined']);
    expect(pnpr.same).toEqual([true, true]);
    expect(loadedNodeCrypto()).toBeUndefined();
    expect(pnpr.use).toThrow('error:1E08010C:DECODER routines::unsupported');
    expect(pnpr.lacking).toThrow(TypeError);
  });
});
