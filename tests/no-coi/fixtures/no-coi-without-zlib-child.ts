/** The child of `no-coi-without-zlib-worker.ts`: the stock child's composition with `zlibAbsent` for `zlibBuiltins`. */
import { zlibAbsent } from '../../../packages/io/src/index.ts';
import {
  type NoCoiChildComposition,
  installNoCoiChildWorker,
} from '../../../packages/runtime-js/src/internal/index.ts';
import { composition as stock } from '../../../packages/workbench/src/workers/no-coi-child-entry.ts';

export const composition: NoCoiChildComposition = {
  ...stock,
  builtins: stock.builtins.map((group) => (group.capability === 'zlib' ? zlibAbsent : group)),
};

export const start = (): void => installNoCoiChildWorker(composition);
