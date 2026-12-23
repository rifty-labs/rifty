// ADR-0629: the guest CPU cap, refused at config time and checked again at owner boot.
import { expect, it } from 'vitest';
import { validateUrlContext, validateWorkbenchOptions } from './internal/workbench-options.ts';
import { inspectPageToWorkbenchOwnerMessage } from './owner-protocol.ts';

const context = validateUrlContext({
  apiBaseUrl: 'https://consumer.test/assets/',
  clientUrl: 'https://consumer.test/',
});
const options = {
  deployment: {
    workers: { owner: '/owner.js', kernel: '/kernel.js', node: '/node.js', devServer: '/dev.js' },
    serviceWorker: { url: '/sw.js', scope: '/' },
  },
  packageAcquisition: { mode: 'snapshot-only' },
  storage: { persistence: 'ephemeral' },
};
const owner = (extra: object) => validateWorkbenchOptions({ ...options, ...extra }, context).owner;

it('omission leaves the owner the default; a positive integer reaches it unchanged', () => {
  expect(owner({})).not.toHaveProperty('maxCpus');
  expect(owner({ maxCpus: undefined })).not.toHaveProperty('maxCpus');
  expect(owner({ maxCpus: 1 }).maxCpus).toBe(1);
  expect(owner({ maxCpus: 64 }).maxCpus).toBe(64);
});

it.each([0, -2, 2.5, Number.NaN, Number.POSITIVE_INFINITY, '4', null, true])(
  'refuses maxCpus %j at config time',
  (maxCpus) => {
    expect(() => owner({ maxCpus })).toThrow(new TypeError('maxCpus must be a positive integer'));
  },
);

it('the owner boot config carries it and refuses a bad one', () => {
  const { deployment, packageAcquisition } = owner({});
  const { kernel, node, devServer } = deployment.workers;
  const initialize = (extra: object) =>
    inspectPageToWorkbenchOwnerMessage({
      type: 'workbench:initialize',
      config: {
        deployment: {
          workers: { kernel, node, devServer },
          previewProbeTimeoutMs: deployment.previewProbeTimeoutMs,
        },
        packageAcquisition,
        storage: { persistence: 'ephemeral' },
        ...extra,
      },
    });
  const boot = initialize({ maxCpus: 6 });
  expect(boot.type === 'workbench:initialize' && boot.config.maxCpus).toBe(6);
  const absent = initialize({});
  expect(absent.type === 'workbench:initialize' && absent.config).not.toHaveProperty('maxCpus');
  expect(() => initialize({ maxCpus: 0 })).toThrow(/owner boot maxCpus/);
});
