/// <reference lib="webworker" />
/**
 * A no-COI toolchain whose owner composition lists no optional part (ADR-0622): no npm installer,
 * no project command, no OPFS storage, twin preparation's absence; and so no shell (nor its git): the
 * stock program and child with the shell's absence, the child with twin preparation's absence
 * (`no-coi-base-composition-program.ts`, `-child.ts`). `?command` in the Worker URL composes the
 * shell, its git and the project command, still without the installer; `?alone` leaves child processes
 * and threads out too.
 */
import type { NoCoiCapability } from '../../../packages/workbench/src/workers/no-coi-owner-composition.ts';

declare const self: DedicatedWorkerGlobalScope;

// A realm without OPFS storage never opens OPFS: each open is told to the page and refused.
const opened = new BroadcastChannel('no-coi-base-composition/opfs-opened');
StorageManager.prototype.getDirectory = () => {
  opened.postMessage(self.name);
  return Promise.reject(
    new DOMException('a realm without OPFS storage opened OPFS', 'SecurityError'),
  );
};

if (self.name === 'rifty-no-coi-node-child/v1')
  (await import('./no-coi-base-composition-child.ts')).startBaseCompositionChild();
else {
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
  const { searchParams } = new URL(self.location.href);
  const command = searchParams.has('command');
  const capabilities: NoCoiCapability[] = [
    ...(searchParams.has('alone') ? [] : (['child-process', 'worker-threads'] as const)),
    'readline',
    'web-streams',
    'vm',
    'wasi',
    'zlib',
    'net',
    'fetch',
    ...(command ? (['shell', 'git'] as const) : []),
  ];
  startNoCoiOwner({
    capabilities,
    program: () => import('./no-coi-base-composition-program.ts'),
    childEntry: () => import('./no-coi-base-composition-child.ts'),
    install: undefined,
    projectCommand: command
      ? () => import('../../../packages/workbench/src/workers/no-coi-project-command.ts')
      : undefined,
    twins: Object.assign(() => import('./no-coi-twins-absent.ts'), { absent: true } as const),
    opfs: undefined,
  });
}
