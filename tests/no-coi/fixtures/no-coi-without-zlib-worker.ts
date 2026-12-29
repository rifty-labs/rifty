/// <reference lib="webworker" />
/**
 * The no-COI toolchain composed without zlib (ADR-0616, ADR-0621, ADR-0622): the stock owner's parts,
 * its list less 'zlib'; the program and the child list `zlibAbsent` in place of `zlibBuiltins`
 * (`no-coi-without-zlib-program.ts`, `-child.ts`).
 */
import { startNoCoiWorker } from '@riftydev/workbench/internal/no-coi/worker';
import { startStockOwnerWithout } from './no-coi-stock-without.ts';

startNoCoiWorker({
  child: async () => (await import('./no-coi-without-zlib-child.ts')).start(),
  owner: () =>
    startStockOwnerWithout('zlib', {
      program: () => import('./no-coi-without-zlib-program.ts'),
      childEntry: () => import('./no-coi-without-zlib-child.ts'),
    }),
});
