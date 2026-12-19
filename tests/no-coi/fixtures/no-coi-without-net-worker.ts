/// <reference lib="webworker" />
/**
 * The no-COI toolchain whose child entry leaves out `@riftydev/net`'s builtins (ADR-0621): the
 * child lists `netAbsent` in place of `netBuiltins` (`no-coi-without-net-child.ts`). The owner, the
 * stock one, composes everything. No public composition API yet (map item 7).
 */
export {};
declare const self: DedicatedWorkerGlobalScope;

if (self.name === 'rifty-no-coi-node-child/v1') await import('./no-coi-without-net-child.ts');
else await import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
