import type { NoCoiCapability } from '@riftydev/runtime-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toolchainCapabilityReport } from './sandbox-capability-report.ts';

/** On real Workers: `no-coi-capability-report.spec.ts`. Here: the inputs its fixtures do not combine. */
describe('toolchainCapabilityReport without child-process', () => {
  const NO_CHILD = {
    status: 'throwing',
    error: {
      name: 'NotImplementedError',
      feature: 'child_process.spawn',
      capability: 'child-process',
    },
  };
  const rows = (childBridge: { readonly routesPreview?: boolean } | null) =>
    toolchainCapabilityReport({ active: true }, childBridge, 'host', ['zlib']).features.filter(
      ({ feature }) => feature.startsWith('child_process.spawn'),
    );

  it('turns spawn and its stdio row throwing, naming the capability', () => {
    expect(rows({})).toEqual([
      { feature: 'child_process.spawn.stdio', ...NO_CHILD },
      { feature: 'child_process.spawn', ...NO_CHILD },
    ]);
  });

  // `require('node:child_process').spawn` throws the absence before any child would need the bridge.
  it('names the absence, not the bridge, where the Service Worker is missing too', () => {
    expect(rows(null)).toEqual(rows({}));
  });
});

const ALL: Record<NoCoiCapability, true> = {
  'child-process': true,
  'worker-threads': true,
  readline: true,
  'web-streams': true,
  vm: true,
  wasi: true,
  zlib: true,
  net: true,
  fetch: true,
  shell: true,
  git: true,
  'npm-install': true,
  'native-twins': true,
  opfs: true,
};
const ids = Object.keys(ALL) as NoCoiCapability[];

it.each(ids)('without %s the report differs from stock: a row of its own', (left) => {
  const features = (capabilities: readonly NoCoiCapability[]) =>
    toolchainCapabilityReport({ active: true }, {}, 'host', capabilities).features;
  const stock = features(ids).map((row) => JSON.stringify(row));
  const changed = features(ids.filter((id) => id !== left)).filter(
    (row) => !stock.includes(JSON.stringify(row)),
  );
  expect(changed).toContainEqual(
    expect.objectContaining({
      status: 'throwing',
      // git's is the shell's: a command of sh in this build.
      error: expect.objectContaining({ capability: left === 'git' ? 'shell' : left }),
    }),
  );
});

it('names every absent capability, where several are absent at once too', () => {
  const { features } = toolchainCapabilityReport({ active: true }, null, 'host', []);
  const named = features.flatMap((row) =>
    row.status === 'throwing' ? [row.error.capability].filter((id) => id !== undefined) : [],
  );
  expect([...new Set(named)].sort()).toEqual(ids.filter((id) => id !== 'git').sort());
});

describe('toolchainCapabilityReport: which refusal a row names', () => {
  afterEach(() => vi.unstubAllGlobals());
  const row = (feature: string, ...input: Parameters<typeof toolchainCapabilityReport>) =>
    toolchainCapabilityReport(...input).features.find((entry) => entry.feature === feature);

  it('turns node:vm throwing without vm, whatever the engine', () => {
    for (const engine of ['host', 'quickjs'] as const)
      expect(row('node:vm', { active: true }, {}, engine, [])).toEqual({
        feature: 'node:vm',
        status: 'throwing',
        error: { name: 'NotImplementedError', feature: 'vm', capability: 'vm' },
      });
  });

  // `startBin` refuses on the page, outside the Service Worker's scope, before the owner hears of it.
  it("keeps the page's scope refusal where net is absent too", () => {
    vi.stubGlobal('location', new URL('https://host.test/app/'));
    const sw = {
      active: true,
      hasOwnScope: true,
      registration: { scope: 'https://host.test/rifty/' } as ServiceWorkerRegistration,
    };
    expect(row('toolchain.dev-hmr', sw, {}, 'host', [])).toEqual({
      feature: 'toolchain.dev-hmr',
      status: 'throwing',
      error: { name: 'NotImplementedError', feature: 'sandbox.preview.service-worker-scope' },
    });
  });

  it("names net for the service worker's missing preview routing where net is absent too", () => {
    expect(
      row('toolchain.dev-hmr', { active: true }, { routesPreview: false }, 'host', []),
    ).toMatchObject({ error: { feature: 'sandbox.toolchain.startBin', capability: 'net' } });
  });
});
