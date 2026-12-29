/**
 * The Node list of `no-coi-without-net-worker.ts`: stock's with `netAbsent` for `netBuiltins` and no
 * net value.
 */
import { netAbsent } from '@riftydev/io';
import {
  type NoCoiChildComposition,
  installNoCoiChildWorker as installChild,
} from '@riftydev/runtime-js/internal';
import { composition as stock } from '../../../packages/workbench/src/workers/no-coi-child-entry.ts';

export const composition: NoCoiChildComposition = {
  ...stock,
  builtins: stock.builtins.map((group) => (group.capability === 'net' ? netAbsent : group)),
  net: undefined,
};

/** A binding: Rollup writes a re-export as another import of its chunk (`no-coi-child-entry.ts`). */
export const installNoCoiChildWorker: typeof installChild = installChild;
