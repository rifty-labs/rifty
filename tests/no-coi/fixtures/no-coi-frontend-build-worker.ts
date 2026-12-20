/// <reference lib="webworker" />
/**
 * The frontend-build set's no-COI toolchain (epic no-coi-composable-sandbox, map item 5): base +
 * child processes + zlib + threads. Its owner is the core (`no-coi-owner-core.ts`) with the set's own composition
 * (ADR-0622): its program module (`no-coi-frontend-build-program.ts`) and its child module
 * (`no-coi-frontend-build-child.ts`), which the owner caches, so that module's imports count in
 * the owner's rows. Later PRs of the item 5 cut change here:
 * - net, shell, npm installer leave this composition one PR each, with their lines in the program
 *   and child modules (a cut in the owner program alone keeps the row red: measured with vm and
 *   WASI, which row 3 made absent, and with shell; OPFS storage left with row 6, shell and its
 *   project command with row 5); each deletes its row from the spec's `STILL_FETCHED`;
 * - item 6: the child module becomes the shipped child entry composed with the same set.
 */
export {};
declare const self: DedicatedWorkerGlobalScope;

// Before any import, so the realm's Resource Timing buffer holds every request it makes: the dev
// server serves one module per source file, past the default 250 entries.
performance.setResourceTimingBufferSize(1_000_000);
if (self.name === 'rifty-no-coi-node-child/v1')
  (await import('./no-coi-frontend-build-child.ts')).startFrontendBuildChild();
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
    program: () => import('./no-coi-frontend-build-program.ts'),
    childEntry: () => import('./no-coi-frontend-build-child.ts'),
    // row 7
    install: {
      installer: () =>
        import('../../../packages/workbench/src/workers/no-coi-toolchain-install.ts'),
      claims: () => import('../../../packages/workbench/src/workers/no-coi-install-claims.ts'),
    },
    // No `projectCommand` (row 5): `project.run` refuses naming 'shell'. No `opfs` (row 6): storage
    // runs in memory.
  });
}
