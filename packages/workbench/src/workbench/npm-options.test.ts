import { expect, it } from 'vitest';
import { validateUrlContext, validateWorkbenchOptions } from './internal/workbench-options.ts';

import { inspectPageToWorkbenchOwnerMessage } from './owner-protocol.ts';

const context = validateUrlContext({
  apiBaseUrl: 'https://consumer.test/assets/',
  clientUrl: 'https://consumer.test/',
});
function input(npmImageUrl?: unknown, publicProjectRoot?: string, npmImageMode?: unknown) {
  return validateWorkbenchOptions(
    {
      npmImageUrl,
      npmImageMode,
      publicProjectRoot,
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
it('what the image answers is one of two modes, and needs the image', () => {
  expect(input('npm.bin')).not.toHaveProperty('npmImageMode');
  expect(input('npm.bin', undefined, 'fallback').npmImageMode).toBe('fallback');
  expect(input('npm.bin', undefined, 'replace').npmImageMode).toBe('replace');
  expect(() => input('npm.bin', undefined, 'both')).toThrow(/npmImageMode/);
  expect(() => input(undefined, undefined, 'fallback')).toThrow(/npmImageMode requires/);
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

it('reserves the npm prefix at option validation only in original mode', () => {
  expect(() => input(undefined, '/usr/local/app')).not.toThrow();
  expect(() => input('npm.bin', '/usr/local/app')).toThrow(/npm prefix/);
  expect(() => input('npm.bin', '/usr/local')).toThrow(/npm prefix/);
  expect(() => input('npm.bin', '/usr/locality')).not.toThrow();
});

it('also rejects the prefix in owner initialization', () => {
  const { deployment, packageAcquisition, npmImageUrl } = input('npm.bin');
  const { kernel, node, devServer } = deployment.workers;
  const config = {
    deployment: {
      workers: { kernel, node, devServer },
      previewProbeTimeoutMs: deployment.previewProbeTimeoutMs,
    },
    packageAcquisition,
    npmImageUrl,
    storage: { persistence: 'ephemeral' },
  };
  const inspect = (publicProjectRoot: string) =>
    inspectPageToWorkbenchOwnerMessage({
      type: 'workbench:initialize',
      config: { ...config, publicProjectRoot },
    });
  expect(() => inspect('/usr/locality')).not.toThrow();
  expect(() => inspect('/usr/local/app')).toThrow(/npm prefix/);
});

it('preserves the terminal install opt-in through page and owner validation', () => {
  const options = {
    deployment: {
      workers: { owner: '/owner', kernel: '/kernel', node: '/node', devServer: '/server' },
      serviceWorker: { url: '/sw.js', scope: '/' },
    },
    storage: { persistence: 'ephemeral' },
  };
  const registry = { registryUrl: '/packages' };
  const normalize = (packageAcquisition: unknown) =>
    validateWorkbenchOptions({ ...options, packageAcquisition }, context).owner;
  expect(normalize(registry).packageAcquisition).not.toHaveProperty('installOnRun');
  const { deployment, packageAcquisition } = normalize({ ...registry, installOnRun: true });
  const { kernel, node, devServer } = deployment.workers;
  const inspect = (acquisition: unknown) =>
    inspectPageToWorkbenchOwnerMessage({
      type: 'workbench:initialize',
      config: {
        deployment: {
          workers: { kernel, node, devServer },
          previewProbeTimeoutMs: deployment.previewProbeTimeoutMs,
        },
        packageAcquisition: acquisition,
        storage: options.storage,
      },
    });
  expect(inspect(structuredClone(packageAcquisition))).toMatchObject({
    config: { packageAcquisition: { installOnRun: true } },
  });
  for (const installOnRun of [false, 'true', 1, null, undefined]) {
    expect(() => normalize({ ...registry, installOnRun })).toThrow(/installOnRun/);
    expect(() => inspect({ ...packageAcquisition, installOnRun })).toThrow(/installOnRun/);
  }
  expect(() => inspect({ mode: 'snapshot-only', installOnRun: true })).toThrow(/invalid fields/);
  expect(() => normalize({ mode: 'snapshot-only', installOnRun: true })).toThrow(/invalid fields/);
});
