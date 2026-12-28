/** The program of `no-coi-without-zlib-worker.ts`: the stock list with `zlibAbsent` for `zlibBuiltins`. */
import { zlibAbsent } from '../../../packages/io/src/index.ts';
import { list as stock } from '../../../packages/workbench/src/workers/no-coi-owner-program.ts';
import type { NoCoiOwnerProgramList } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';

export { check, install } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';

export const list: NoCoiOwnerProgramList = {
  ...stock,
  builtins: stock.builtins.map((group) => (group.capability === 'zlib' ? zlibAbsent : group)),
};
