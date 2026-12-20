/// <reference lib="webworker" />
/**
 * A no-COI toolchain whose owner composition lists no optional part (ADR-0622): no npm installer,
 * no project command. Every builtin group, the stock child entry; children run the stock child.
 * `?command` in the Worker URL composes the project command, still without the installer.
 */
export {};
declare const self: DedicatedWorkerGlobalScope;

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
    '../../../packages/workbench/src/workers/no-coi-toolchain-owner.ts'
  );
  startNoCoiOwner({
    program: () => import('../../../packages/workbench/src/workers/no-coi-stock-program.ts'),
    childEntry: () => import('../../../packages/workbench/src/workers/no-coi-child-entry.ts'),
    savedToolchain: () =>
      import('../../../packages/workbench/src/workers/no-coi-saved-toolchain.ts'),
    snapshotApplication: () =>
      import('../../../packages/workbench/src/workers/no-coi-snapshot-application.ts'),
    ...(new URL(self.location.href).searchParams.has('command')
      ? {
          projectCommand: () =>
            import('../../../packages/workbench/src/workers/no-coi-project-command.ts'),
        }
      : {}),
  });
}
