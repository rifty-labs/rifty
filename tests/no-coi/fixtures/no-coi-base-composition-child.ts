/**
 * The child of `no-coi-base-composition-worker.ts`: the stock child's composition, twin preparation's
 * absence, and the shell's absence unless the composition has the shell (`?command`); `?alone`: child
 * processes' and threads' absences too.
 */
import { childProcessAbsent, workerThreadsAbsent } from '@riftydev/io';
import {
  type NoCoiChildComposition,
  installNoCoiChildWorker as installChild,
} from '@riftydev/runtime-js/internal';
import { composition as stock } from '../../../packages/workbench/src/workers/no-coi-child-entry.ts';
import { execOnly } from './no-coi-exec-only.ts';

const { searchParams } = new URL(self.location.href);
const command = searchParams.has('command');
const alone = [childProcessAbsent, workerThreadsAbsent];

export const composition: NoCoiChildComposition = {
  ...stock,
  ...(searchParams.has('alone')
    ? {
        builtins: stock.builtins.map(
          (group) => alone.find(({ capability }) => capability === group.capability) ?? group,
        ),
      }
    : {}),
  ...(command ? {} : { installShell: execOnly }),
  prepareTwins: Object.assign(
    async () =>
      (await import('@riftydev/workbench/internal/no-coi/native-twins-absent')).twinsAbsent,
    {
      absent: true,
    } as const,
  ),
};

/** A binding: Rollup writes a re-export as another import of its chunk (`no-coi-child-entry.ts`). */
export const installNoCoiChildWorker: typeof installChild = installChild;
