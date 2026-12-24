import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sandboxRegistry } from './sandbox-registry.ts';

beforeAll(() => void vi.stubGlobal('location', new URL('https://proxy.test/app')));
afterAll(() => void vi.unstubAllGlobals());

const registry = { registryUrl: 'https://proxy.test/npm', registryOrigin: 'https://registry.test' };
const toolchain = { workerUrl: '/worker.js', npmImageUrl: 'https://proxy.test/npm.bin' };

it('the npm image answers everything, or in `fallback` what the client lacks, on the same registry', () => {
  expect(sandboxRegistry({ ...toolchain, ...registry })).not.toHaveProperty('npmFallback');
  expect(
    sandboxRegistry({ ...toolchain, ...registry, npmImageMode: 'replace' }),
  ).not.toHaveProperty('npmFallback');
  expect(sandboxRegistry({ ...toolchain, ...registry, npmImageMode: 'fallback' })).toMatchObject({
    npmImageUrl: toolchain.npmImageUrl,
    npmFallback: { registry: 'https://registry.test' },
  });
  expect(sandboxRegistry({ ...toolchain, npmImageMode: 'fallback' })).toMatchObject({
    npmFallback: { registry: null },
  });
});

it('refuses a mode it does not know and a mode without the image', () => {
  expect(() => sandboxRegistry({ ...toolchain, npmImageMode: 'both' as 'fallback' })).toThrow(
    /npmImageMode/,
  );
  expect(() =>
    sandboxRegistry({ workerUrl: '/worker.js', ...registry, npmImageMode: 'fallback' }),
  ).toThrow(/requires npmImageUrl/);
});
