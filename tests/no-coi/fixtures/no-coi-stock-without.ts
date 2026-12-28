/// <reference lib="webworker" />
/**
 * The stock owner's parts, its composition less one capability whose only parts are the program's and
 * the child's (ADR-0622): the fixtures `no-coi-without-net-worker.ts` and `-zlib-worker.ts` hand
 * their program and child modules, each the stock one with that capability's absence.
 */
import { opfsStorage } from '@riftydev/vfs/internal/opfs';
import type {
  NoCoiCapability,
  NoCoiOwnerComposition,
} from '@riftydev/workbench/internal/no-coi/owner';

const STOCK: readonly NoCoiCapability[] = [
  'child-process',
  'worker-threads',
  'readline',
  'web-streams',
  'vm',
  'wasi',
  'zlib',
  'net',
  'fetch',
  'shell',
  'git',
  'npm-install',
  'native-twins',
  'opfs',
];

export async function startStockOwnerWithout(
  left: NoCoiCapability,
  realms: Pick<NoCoiOwnerComposition, 'program' | 'childEntry'>,
): Promise<void> {
  // As the stock entry: the runtime Worker picks its storage by this mark when it starts.
  Object.defineProperty(globalThis, Symbol.for('rifty.runtime-js.sandbox-toolchain.v1'), {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
  const { startNoCoiOwner } = await import('@riftydev/workbench/internal/no-coi/owner');
  startNoCoiOwner({
    capabilities: STOCK.filter((capability) => capability !== left),
    ...realms,
    install: {
      installer: () => import('@riftydev/workbench/internal/no-coi/npm-install'),
      claims: () => import('@riftydev/workbench/internal/no-coi/npm-install-claims'),
    },
    projectCommand: () => import('@riftydev/workbench/internal/no-coi/project-command'),
    twins: () => import('@riftydev/workbench/internal/no-coi/native-twins'),
    opfs: opfsStorage,
  });
}
