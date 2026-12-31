import type { NoCoiCapability, RuntimeOptions } from '@riftydev/runtime-js';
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
      /** `capability`: the composition's absent capability the call's error names (ADR-0622 2026-12-28 row 2). */
      readonly error:
        | {
            readonly name: 'NotImplementedError';
            readonly feature: string;
            readonly capability?: NoCoiCapability;
          }
        | { readonly name: 'StorageCapabilityError'; readonly capability: 'opfs' };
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
    { feature: 'worker_threads.Worker', status: 'working' },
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
      error: { name: 'NotImplementedError', feature: 'worker_threads.Worker.shared-memory' },
    },
    { feature: 'toolchain.dev-hmr', status: 'working' },
  ],
} satisfies SandboxCapabilityReport);

/** Rows whose realm the bridge starts → the call's refusal without one. */
const BRIDGED: ReadonlyMap<string, string> = new Map([
  ['child_process.spawn.stdio', 'child_process.spawn.service-worker'],
  ['child_process.spawn', 'child_process.spawn.service-worker'],
  ['worker_threads.Worker', 'worker_threads.Worker'],
  ['toolchain.threaded-wasm', 'worker_threads.Worker'],
]);

type AbsentRow = readonly [NoCoiCapability, string, string, NoCoiCapability?];

/**
 * Capability → the row its absence makes `throwing`, in place or after stock's: row feature, the
 * call's error's `feature` (a module's: what each member's starts with, ADR-0621 §3; none: OPFS's
 * `StorageCapabilityError`), the capability that error names when not its own. Stock lists all.
 */
const ABSENT_ROWS: readonly AbsentRow[] = [
  ['child-process', 'child_process.spawn.stdio', 'child_process.spawn'],
  ['child-process', 'child_process.spawn', 'child_process.spawn'],
  ['child-process', 'child_process.execSync', 'child_process.execSync'],
  // Its command line is sh's.
  ['shell', 'child_process.execSync', 'sh'],
  ['worker-threads', 'worker_threads.Worker', 'worker_threads.Worker'],
  ['worker-threads', 'toolchain.threaded-wasm', 'worker_threads.Worker'],
  ['worker-threads', 'node:worker_threads', 'worker_threads'],
  ['npm-install', 'npm.install', 'sandbox.toolchain.install'],
  ['net', 'toolchain.dev-hmr', 'sandbox.toolchain.startBin'],
  ['net', 'node:net', 'net'],
  ['vm', 'node:vm', 'vm'],
  ['fetch', 'fetch', 'fetch'],
  ['readline', 'node:readline', 'readline'],
  ['web-streams', 'node:stream/web', 'stream/web'],
  ['wasi', 'node:wasi', 'wasi'],
  ['zlib', 'node:zlib', 'zlib'],
  ['shell', 'project.run', 'sandbox.project.run'],
  ['shell', 'sh', 'sh'],
  // Names 'shell', as its call does: git is a command of the shell in this build (until it composes without git, ADR-0622).
  ['git', 'git', 'child_process.spawn.shell-command', 'shell'],
  ['native-twins', 'npm.native-twins', 'twin-catalogue'],
  ['opfs', 'storage.opfs', ''],
];

function absentRow([capability, feature, call, named = capability]: AbsentRow) {
  return {
    feature,
    status: 'throwing' as const,
    error: call
      ? { name: 'NotImplementedError' as const, feature: call, capability: named }
      : { name: 'StorageCapabilityError' as const, capability: 'opfs' as const },
  };
}

/**
 * The toolchain sandbox's report now: children need the bridge, preview the SW's parts, every row
 * the owner's composition. Each way in as its call: a program's absent module before the bridge,
 * the page's preview refusal before the owner's.
 */
export function toolchainCapabilityReport(
  sw: SandboxServiceWorker,
  childBridge: { readonly routesPreview?: boolean } | null,
  vmEngine: RuntimeOptions['vmEngine'],
  capabilities: readonly NoCoiCapability[],
): SandboxCapabilityReport {
  const absent = ABSENT_ROWS.filter(([capability]) => !capabilities.includes(capability));
  const stock: readonly SandboxCapabilityFeature[] = [
    ...TOOLCHAIN_CAPABILITY_REPORT.features,
    vmEngine === 'quickjs'
      ? { feature: 'node:vm', status: 'working' }
      : {
          feature: 'node:vm',
          status: 'degraded',
          warning:
            "host engine: contexts share the host's built-in classes, so instanceof is true across contexts and a patched prototype is seen by all; select vmEngine: 'quickjs' for a real realm",
        },
  ];
  const rows = stock.map((row): SandboxCapabilityFeature => {
    const entry = absent.find(([, feature]) => feature === row.feature);
    const unbridged = childBridge === null && !entry ? BRIDGED.get(row.feature) : undefined;
    const shown =
      unbridged !== undefined
        ? {
            feature: row.feature,
            status: 'throwing' as const,
            error: { name: 'NotImplementedError' as const, feature: unbridged },
          }
        : previewCapability(sw, row, childBridge?.routesPreview);
    return entry &&
      (shown === row ||
        shown.status !== 'throwing' ||
        ('feature' in shown.error && shown.error.feature === entry[2]))
      ? absentRow(entry)
      : shown;
  });
  for (const entry of absent) {
    const [, feature] = entry;
    if (rows.some((row) => row.feature === feature)) continue;
    // A program's `sh` and git are its children: without those `spawn` itself refuses.
    const child =
      (feature === 'sh' || feature === 'git') && !capabilities.includes('child-process');
    rows.push(absentRow(child ? ['child-process', feature, 'child_process.spawn'] : entry));
  }
  return freezeDeep({ ...TOOLCHAIN_CAPABILITY_REPORT, features: rows });
}
