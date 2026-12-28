import { describe, expect, it } from 'vitest';
import { toolchainCapabilityReport } from './sandbox-capability-report.ts';

/** No fixture composes without child processes: the rows a composition without them reports (ADR-0622 2026-12-28 row 2). */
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
