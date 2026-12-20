/// <reference lib="webworker" />
/**
 * The frontend-build set's no-COI toolchain (epic no-coi-composable-sandbox, map item 5): base +
 * child processes + zlib + threads. Today its owner is the stock one; its child module
 * (`no-coi-frontend-build-child.ts`) lists every group. Later PRs of the item 5 cut change here:
 * - owner core takes a composition: the owner branch imports the set's own owner entry, listing
 *   base, child processes, zlib and threads, in place of the stock worker. The owner caches the
 *   child module it composes, so from then on this child module's imports count in the owner's
 *   rows, and the spec's two assertions on it (the owner requested the stock child module, never
 *   this one) change with it;
 * - vm and WASI, net, shell, OPFS storage, npm installer leave that composition one PR each, and
 *   the child module it caches (a cut in the owner program alone keeps the row red: measured with
 *   vm and WASI); each deletes its row from the spec's `STILL_FETCHED`;
 * - item 6: the child module becomes the shipped child entry composed with the same set.
 */
export {};
declare const self: DedicatedWorkerGlobalScope;

// Before any import, so the realm's Resource Timing buffer holds every request it makes: the dev
// server serves one module per source file, past the default 250 entries.
performance.setResourceTimingBufferSize(1_000_000);
if (self.name === 'rifty-no-coi-node-child/v1')
  (await import('./no-coi-frontend-build-child.ts')).startFrontendBuildChild();
else await import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
