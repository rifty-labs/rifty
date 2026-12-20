/// <reference lib="webworker" />
/**
 * The frontend-build set without zlib (map item 5; user, 2026-12-19: zlib is the host's choice):
 * `no-coi-frontend-build-worker.ts` whose program and child modules list `zlibAbsent`. A project
 * that sets `build.reportCompressedSize: false` builds; under Vite's default config `zlib.gzip`
 * throws by name. Its own trio, so neither set's requests hold the other's modules; every other
 * line follows the set's: a cut there is made here too.
 */
export {};
declare const self: DedicatedWorkerGlobalScope;

// Before any import, so the realm's Resource Timing buffer holds every request it makes.
performance.setResourceTimingBufferSize(1_000_000);
if (self.name === 'rifty-no-coi-node-child/v1')
  (await import('./no-coi-frontend-build-no-zlib-child.ts')).startFrontendBuildChild();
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
    program: () => import('./no-coi-frontend-build-no-zlib-program.ts'),
    childEntry: () => import('./no-coi-frontend-build-no-zlib-child.ts'),
    // row 7
    install: {
      installer: () =>
        import('../../../packages/workbench/src/workers/no-coi-toolchain-install.ts'),
      claims: () => import('../../../packages/workbench/src/workers/no-coi-install-claims.ts'),
    },
    projectCommand: () =>
      import('../../../packages/workbench/src/workers/no-coi-project-command.ts'), // row 5
    // No `opfs` (row 6): storage runs in memory.
  });
}
