/**
 * The Node list of `no-coi-base-composition-worker.ts`: stock's, twin preparation's absence, and the
 * shell's absence unless the composition has the shell (`?command`); `?alone`: child processes' and
 * threads' absences too.
 */
import { childProcessAbsent, workerThreadsAbsent } from '@riftydev/io';
import {
  type NoCoiChildComposition,
  installNoCoiChildWorker as installChild,
} from '@riftydev/runtime-js/internal';
import { nativeTwinsAbsent } from '@riftydev/workbench/internal/no-coi/native-twins-absent-part';
import { noCoiShellAbsent } from '@riftydev/workbench/internal/no-coi/shell-absent';
import { composition as stock } from '../../../packages/workbench/src/workers/no-coi-child-entry.ts';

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
  ...(command ? {} : { shell: noCoiShellAbsent }),
  twins: nativeTwinsAbsent,
};

/** A binding: Rollup writes a re-export as another import of its chunk (`no-coi-child-entry.ts`). */
export const installNoCoiChildWorker: typeof installChild = installChild;
