/// <reference lib="webworker" />
/**
 * The stock owner's parts, its composition less one capability whose only part is the Node list's
 * (ADR-0622): the fixtures `no-coi-without-net-worker.ts` and `-zlib-worker.ts` hand their child stage,
 * the stock Node list with that capability's absence.
 */
import { opfsStorage } from '@riftydev/vfs/internal/opfs';
import type { NoCoiListedCapability } from '@riftydev/workbench/internal/no-coi/owner';
import type { NoCoiOwnerModule } from '@riftydev/workbench/internal/no-coi/worker';

const LISTED: readonly NoCoiListedCapability[] = [
  'child-process',
  'worker-threads',
  'readline',
  'web-streams',
  'vm',
  'wasi',
  'zlib',
  'net',
  'fetch',
  'native-twins',
];

export async function stockOwnerWithout(left: NoCoiListedCapability): Promise<NoCoiOwnerModule> {
  const { noCoiOwner } = await import('@riftydev/workbench/internal/no-coi/owner');
  return {
    start: noCoiOwner({
      capabilities: LISTED.filter((capability) => capability !== left),
      program: () => import('@riftydev/workbench/internal/no-coi/program'),
      install: {
        installer: () => import('@riftydev/workbench/internal/no-coi/npm-install'),
        claims: () => import('@riftydev/workbench/internal/no-coi/npm-install-claims'),
      },
      projectCommand: () => import('@riftydev/workbench/internal/no-coi/project-command'),
      opfs: opfsStorage,
    }),
  };
}
