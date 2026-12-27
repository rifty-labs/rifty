import type { RuntimeOptions } from '@riftydev/runtime-js';
import { freezeDeep } from './freeze-deep.ts';
import { type SandboxServiceWorker, previewCapability } from './sandbox-service-worker.ts';

export type SandboxCapabilityFeature =
  | { readonly feature: string; readonly status: 'working' }
  | {
      readonly feature: string;
      readonly status: 'degraded';
      readonly warning: string;
      readonly value?: number;
    }
  | {
      readonly feature: string;
      readonly status: 'throwing';
      readonly error: { readonly name: 'NotImplementedError'; readonly feature: string };
    };

export interface SandboxCapabilityReport {
  readonly schemaVersion: 1;
  readonly tier: 'shared-memory-free';
  readonly features: readonly SandboxCapabilityFeature[];
}

const TOOLCHAIN_CAPABILITY_REPORT = freezeDeep({
  schemaVersion: 1,
  tier: 'shared-memory-free',
  features: [
    { feature: 'fs', status: 'working' },
    { feature: 'npm.install', status: 'working' },
    { feature: 'node_modules.bin', status: 'working' },
    { feature: 'child_process.spawn.stdio', status: 'working' },
    {
      feature: 'child_process.spawn',
      status: 'working',
    },
    {
      feature: 'worker_threads.Worker',
      status: 'throwing',
      error: { name: 'NotImplementedError', feature: 'worker_threads.Worker' },
    },
    {
      feature: 'os.parallelism',
      status: 'degraded',
      warning: 'reports one CPU; host parallelism is not exposed',
      value: 1,
    },
    {
      feature: 'child_process.execSync',
      status: 'throwing',
      error: { name: 'NotImplementedError', feature: 'child_process.execSync' },
    },
    {
      feature: 'toolchain.threaded-wasm',
      status: 'throwing',
      error: { name: 'NotImplementedError', feature: 'worker_threads.Worker' },
    },
    { feature: 'toolchain.dev-hmr', status: 'working' },
  ],
} satisfies SandboxCapabilityReport);

/** The toolchain sandbox's report now: children need the bridge, preview the SW's parts. */
export function toolchainCapabilityReport(
  sw: SandboxServiceWorker,
  childBridge: { readonly routesPreview?: boolean } | null,
  vmEngine: RuntimeOptions['vmEngine'],
): SandboxCapabilityReport {
  return freezeDeep({
    ...TOOLCHAIN_CAPABILITY_REPORT,
    features: [
      ...TOOLCHAIN_CAPABILITY_REPORT.features.map((feature) =>
        feature.feature.startsWith('child_process.spawn') && childBridge === null
          ? {
              feature: feature.feature,
              status: 'throwing' as const,
              error: {
                name: 'NotImplementedError' as const,
                feature: 'child_process.spawn.service-worker',
              },
            }
          : previewCapability(sw, feature, childBridge?.routesPreview),
      ),
      vmEngine === 'quickjs'
        ? { feature: 'node:vm', status: 'working' as const }
        : {
            feature: 'node:vm',
            status: 'degraded' as const,
            warning:
              "host engine: contexts share the host's built-in classes, so instanceof is true across contexts and a patched prototype is seen by all; select vmEngine: 'quickjs' for a real realm",
          },
    ],
  });
}
