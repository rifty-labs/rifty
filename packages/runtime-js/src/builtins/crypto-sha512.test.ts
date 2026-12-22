import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- the generator is plain dev-only JS without declarations
import { sha512Wasm } from './crypto-sha512-wasm.mjs';
import { SHA512_WASM } from './crypto-sha512.ts';

// Digests = Node: parity cases `crypto/sha512-*` (isolate: `isolate-host/tests/crypto-sha512.test.ts`).
describe('sha512 wasm module', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('the shipped literal is the generator output', () => {
    expect(SHA512_WASM).toBe(Buffer.from(sha512Wasm() as Uint8Array).toString('hex'));
  });

  it('a realm without WebAssembly gets a loud gap at its first block, not at load', async () => {
    vi.stubGlobal('WebAssembly', undefined);
    vi.resetModules();
    const { Sha512 } = await import('./crypto-sha512.ts');
    const { NotImplementedError } = await import('@riftydev/io');
    const hash = new Sha512(64);
    hash.update(new Uint8Array(127));
    expect(() => hash.update(new Uint8Array(1))).toThrow(NotImplementedError);
    expect(() => new Sha512(48).digest()).toThrow(NotImplementedError);
  });
});
