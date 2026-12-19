/// <reference lib="webworker" />
/**
 * The no-COI toolchain whose child entry leaves out the zlib group (ADR-0616, ADR-0621): the child
 * lists `zlibAbsent` in place of `zlibBuiltins` (`no-coi-without-zlib-child.ts`). The owner, the
 * stock one, composes everything. No public composition API yet (map item 7).
 */
export {};
declare const self: DedicatedWorkerGlobalScope;

if (self.name === 'rifty-no-coi-node-child/v1') await import('./no-coi-without-zlib-child.ts');
else await import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
