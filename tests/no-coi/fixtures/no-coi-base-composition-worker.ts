/// <reference lib="webworker" />
/**
 * A no-COI toolchain whose owner composition lists no optional part (ADR-0622): no npm installer,
 * no project command, no OPFS storage, twin preparation's absence. The stock program (every builtin group and `sh` for child processes) and child entry; children run the stock child.
 * `?command` in the Worker URL composes the project command, still without the installer.
 */
export {};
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
  (await import('../../../packages/workbench/src/workers/no-coi-child-entry.ts')).startNoCoiChild();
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
  startNoCoiOwner({
    program: () => import('../../../packages/workbench/src/workers/no-coi-owner-program.ts'),
    childEntry: () => import('../../../packages/workbench/src/workers/no-coi-child-entry.ts'),
    twins: () => import('./no-coi-twins-absent.ts'),
    ...(new URL(self.location.href).searchParams.has('command')
      ? {
          projectCommand: () =>
            import('../../../packages/workbench/src/workers/no-coi-project-command.ts'),
        }
      : {}),
  });
}
