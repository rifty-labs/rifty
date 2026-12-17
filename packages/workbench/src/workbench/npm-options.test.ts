import { expect, it } from 'vitest';
import { validateUrlContext, validateWorkbenchOptions } from './internal/workbench-options.ts';

const context = validateUrlContext({
  apiBaseUrl: 'https://consumer.test/assets/',
  clientUrl: 'https://consumer.test/',
});
function input(npmImageUrl?: unknown) {
  return validateWorkbenchOptions(
    {
      npmImageUrl,
      deployment: {
        workers: {
          owner: '/owner.js',
          kernel: '/kernel.js',
          node: '/node.js',
          devServer: '/dev.js',
        },
        serviceWorker: { url: '/sw.js', scope: '/' },
      },
      packageAcquisition: { mode: 'snapshot-only' },
      storage: { persistence: 'ephemeral' },
    },
    context,
  ).owner;
}

it('opts in only with the same-origin image and resolves it on the page', () => {
  expect(input()).not.toHaveProperty('npmImageUrl');
  expect(input('npm.bin').npmImageUrl).toBe('https://consumer.test/assets/npm.bin');
});
it.each([
  '',
  null,
  42,
  '//elsewhere.test/npm.bin',
  'https://a:b@consumer.test/x',
  'blob:https://consumer.test/x',
  'data:,bytes',
])('refuses a malformed or foreign npm image %j', (url) => {
  expect(() => input(url)).toThrow(/npmImageUrl/);
});

it('requires an upstream origin when the image uses a loopback registry proxy', () => {
  const options = {
    deployment: {
      workers: { owner: '/owner', kernel: '/kernel', node: '/node', devServer: '/server' },
      serviceWorker: { url: '/sw.js', scope: '/' },
    },
    storage: { persistence: 'ephemeral' },
    packageAcquisition: { registryUrl: 'http://localhost:5299/proxy' },
  };
  expect(() => validateWorkbenchOptions(options, context)).not.toThrow();
  expect(() => validateWorkbenchOptions({ ...options, npmImageUrl: '/npm.bin' }, context)).toThrow(
    /registryOrigin/,
  );
});
