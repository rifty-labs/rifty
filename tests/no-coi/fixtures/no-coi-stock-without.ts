/// <reference lib="webworker" />
/**
 * The stock owner's parts, its composition less one capability whose only parts are the program's and
 * the child's (ADR-0622): the fixtures `no-coi-without-net-worker.ts` and `-zlib-worker.ts` hand
 * their program and child modules, each the stock one with that capability's absence.
 */
import { opfsStorage } from '../../../packages/vfs/src/opfs-storage.ts';
import type {
  NoCoiCapability,
  NoCoiOwnerComposition,
} from '../../../packages/workbench/src/workers/no-coi-owner-composition.ts';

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
  const { startNoCoiOwner } = await import(
    '../../../packages/workbench/src/workers/no-coi-owner-core.ts'
  );
  startNoCoiOwner({
    capabilities: STOCK.filter((capability) => capability !== left),
    ...realms,
    install: {
      installer: () =>
        import('../../../packages/workbench/src/workers/no-coi-toolchain-install.ts'),
      claims: () => import('../../../packages/workbench/src/workers/no-coi-install-claims.ts'),
    },
    projectCommand: () =>
      import('../../../packages/workbench/src/workers/no-coi-project-command.ts'),
    twins: () => import('../../../packages/workbench/src/workers/no-coi-twin-preparation.ts'),
    opfs: opfsStorage,
  });
}
