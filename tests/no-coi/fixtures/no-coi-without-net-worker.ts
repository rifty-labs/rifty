/// <reference lib="webworker" />
/**
 * The no-COI toolchain composed without `@riftydev/net` (ADR-0621, ADR-0622): the stock owner's
 * parts, its list less 'net'; the program and the child list `netAbsent` in place of `netBuiltins`
 * and none of net's parts (`no-coi-without-net-program.ts`, `-child.ts`).
 */
import { startNoCoiWorker } from '@riftydev/workbench/internal/no-coi/worker';
import { startStockOwnerWithout } from './no-coi-stock-without.ts';

startNoCoiWorker({
  child: async () => (await import('./no-coi-without-net-child.ts')).start(),
  owner: () =>
    startStockOwnerWithout('net', {
      program: () => import('./no-coi-without-net-program.ts'),
      childEntry: () => import('./no-coi-without-net-child.ts'),
    }),
});
