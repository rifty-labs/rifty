/** The program of `no-coi-without-net-worker.ts`: the stock list with `netAbsent` for `netBuiltins`, no net part. */
import { netAbsent } from '../../../packages/io/src/index.ts';
import { list as stock } from '../../../packages/workbench/src/workers/no-coi-owner-program.ts';
import type { NoCoiOwnerProgramList } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';

export { check, install } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';

export const list: NoCoiOwnerProgramList = {
  ...stock,
  builtins: stock.builtins.map((group) => (group.capability === 'net' ? netAbsent : group)),
  net: undefined,
};
