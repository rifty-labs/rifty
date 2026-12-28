/**
 * The child of `no-coi-without-net-worker.ts`: the stock child's composition with `netAbsent` for
 * `netBuiltins` and none of net's parts.
 */
import { netAbsent } from '../../../packages/io/src/index.ts';
import {
  type NoCoiChildComposition,
  installNoCoiChildWorker,
} from '../../../packages/runtime-js/src/internal/index.ts';
import { composition as stock } from '../../../packages/workbench/src/workers/no-coi-child-entry.ts';

export const composition: NoCoiChildComposition = {
  ...stock,
  builtins: stock.builtins.map((group) => (group.capability === 'net' ? netAbsent : group)),
  installRegistry: undefined,
  portsHoldLoop: undefined,
  watchPorts: undefined,
};

export const start = (): void => installNoCoiChildWorker(composition);
