/** The program of `no-coi-without-net-worker.ts`: the stock list with `netAbsent` for `netBuiltins`, no net part. */
import { netAbsent } from '@riftydev/io';
import type { NoCoiOwnerProgramList } from '@riftydev/workbench/internal/no-coi/program';
import { list as stock } from '../../../packages/workbench/src/workers/no-coi-owner-program.ts';

export { check, install } from '@riftydev/workbench/internal/no-coi/program';

export const list: NoCoiOwnerProgramList = {
  ...stock,
  builtins: stock.builtins.map((group) => (group.capability === 'net' ? netAbsent : group)),
  net: undefined,
};
