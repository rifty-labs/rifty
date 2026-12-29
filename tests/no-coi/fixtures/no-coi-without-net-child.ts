/**
 * The child of `no-coi-without-net-worker.ts`: the stock child's composition with `netAbsent` for
 * `netBuiltins` and none of net's parts.
 */
import { netAbsent } from '@riftydev/io';
import type { NoCoiChildComposition } from '@riftydev/runtime-js/internal';
import { composition as stock } from '../../../packages/workbench/src/workers/no-coi-child-entry.ts';

export const composition: NoCoiChildComposition = {
  ...stock,
  builtins: stock.builtins.map((group) => (group.capability === 'net' ? netAbsent : group)),
  installRegistry: undefined,
  portsHoldLoop: undefined,
  watchPorts: undefined,
};

export { installNoCoiChildWorker } from '@riftydev/runtime-js/internal';
