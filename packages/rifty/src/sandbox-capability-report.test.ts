import type { NoCoiCapability } from '@riftydev/runtime-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type SandboxCapabilityFeature,
  toolchainCapabilityReport,
} from './sandbox-capability-report.ts';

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

const named = (row: SandboxCapabilityFeature) =>
  row.status === 'throwing' ? row.error.capability : undefined;
// git's row is the shell's: a command of sh in this build.
const spoken = (absent: readonly NoCoiCapability[]) =>
  [...new Set(absent.map((id) => (id === 'git' ? 'shell' : id)))].sort();

const narrow = {
  active: true,
  hasOwnScope: true,
  registration: { scope: 'https://host.test/rifty/' } as ServiceWorkerRegistration,
};
/** What the page has beside the composition: each may refuse first in a row an absence shares. */
const PAGES = [
  ['a children bridge', { active: true }, {}],
  ['no children bridge', { active: true }, null],
  ['a service worker without preview routing', { active: true }, { routesPreview: false }],
  ['a service worker scope beside the page', narrow, {}],
] as const;

describe.each(PAGES)('every absent capability is named: %s', (_, sw, bridge) => {
  beforeEach(() => vi.stubGlobal('location', new URL('https://host.test/app/')));
  afterEach(() => vi.unstubAllGlobals());
  const features = (capabilities: readonly NoCoiCapability[]) =>
    toolchainCapabilityReport(sw, bridge, 'host', capabilities).features;

  it.each(ids)('without %s the rows that change name it, no other', (left) => {
    const stock = features(ids).map((row) => JSON.stringify(row));
    const changed = features(ids.filter((id) => id !== left)).filter(
      (row) => !stock.includes(JSON.stringify(row)),
    );
    expect([...new Set(changed.map(named))]).toEqual(spoken([left]));
  });

  it('without any: each', () => {
    const all = features([]).map(named);
    expect([...new Set(all.filter((id) => id !== undefined))].sort()).toEqual(spoken(ids));
  });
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
    expect(row('toolchain.dev-hmr', narrow, {}, 'host', [])).toEqual({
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
