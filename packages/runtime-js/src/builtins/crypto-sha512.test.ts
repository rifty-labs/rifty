import { hash as nodeHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- the generator is plain dev-only JS without declarations
import { sha512Wasm } from './crypto-sha512-wasm.mjs';
import { SHA512_WASM, Sha512 } from './crypto-sha512.ts';

// Digests = Node: parity cases `crypto/sha512-*` (isolate: `isolate-host/tests/crypto-sha512.test.ts`).
describe('sha512 wasm module', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('the shipped literal is the generator output', () => {
    expect(SHA512_WASM).toBe(Buffer.from(sha512Wasm() as Uint8Array).toString('hex'));
  });

  // Node's `crypto.hash` takes it (`Hash#update` throws ERR_OUT_OF_RANGE from 2^31 B).
  it('one update of 2^32 bytes = Node crypto.hash', { timeout: 120_000 }, () => {
    const data = new Uint8Array(2 ** 32);
    const hash = new Sha512(64);
    hash.update(data);
    expect(Buffer.from(hash.digest()).toString('hex')).toBe(nodeHash('sha512', data));
  });

  it('a realm without WebAssembly gets a loud gap at its first block, not at load', async () => {
    vi.stubGlobal('WebAssembly', undefined);
    vi.resetModules();
    const { Sha512 } = await import('./crypto-sha512.ts');
    const { NotImplementedError } = await import('@riftydev/io');
    const hash = new Sha512(64);
    hash.update(new Uint8Array(127));
    expect(() => hash.update(new Uint8Array(1))).toThrow(NotImplementedError);
  });
});
