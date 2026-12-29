/**
 * The program of `no-coi-base-composition-worker.ts`: the stock list (it imports the stock program
 * module, which a row holds), its shell's absence unless the composition has the shell (`?command`);
 * `?alone`: child processes' and threads' absences too.
 */
import { childProcessAbsent, workerThreadsAbsent } from '@riftydev/io';
import type { NoCoiOwnerProgramList } from '@riftydev/workbench/internal/no-coi/program';
import { list as stock } from '../../../packages/workbench/src/workers/no-coi-owner-program.ts';
import { execOnly } from './no-coi-exec-only.ts';

export { check, install } from '@riftydev/workbench/internal/no-coi/program';

const { searchParams } = new URL(self.location.href);
const alone = [childProcessAbsent, workerThreadsAbsent];

export const list: NoCoiOwnerProgramList = {
  ...stock,
  ...(searchParams.has('command') ? {} : { installShell: execOnly }),
  ...(searchParams.has('alone')
    ? {
        builtins: stock.builtins.map(
          (group) => alone.find(({ capability }) => capability === group.capability) ?? group,
        ),
      }
    : {}),
};
