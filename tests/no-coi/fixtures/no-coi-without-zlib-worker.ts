/// <reference lib="webworker" />
/**
 * The no-COI toolchain composed without zlib (ADR-0616, ADR-0621, ADR-0622): the stock owner's parts,
 * its list less 'zlib'; the program and the child list `zlibAbsent` in place of `zlibBuiltins`
 * (`no-coi-without-zlib-program.ts`, `-child.ts`).
 */
import { startNoCoiWorker } from '@riftydev/workbench/internal/no-coi/worker';
import { startStockOwnerWithout } from './no-coi-stock-without.ts';

startNoCoiWorker({
  child: () => import('./no-coi-without-zlib-child.ts'),
  owner: (child) =>
    startStockOwnerWithout('zlib', () => import('./no-coi-without-zlib-program.ts'), child),
});
