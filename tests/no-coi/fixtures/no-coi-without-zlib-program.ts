/** The program of `no-coi-without-zlib-worker.ts`: the stock list with `zlibAbsent` for `zlibBuiltins`. */
import { zlibAbsent } from '@riftydev/io';
import type { NoCoiOwnerProgramList } from '@riftydev/workbench/internal/no-coi/program';
import { list as stock } from '../../../packages/workbench/src/workers/no-coi-owner-program.ts';

export { check, install } from '@riftydev/workbench/internal/no-coi/program';

export const list: NoCoiOwnerProgramList = {
  ...stock,
  builtins: stock.builtins.map((group) => (group.capability === 'zlib' ? zlibAbsent : group)),
};
