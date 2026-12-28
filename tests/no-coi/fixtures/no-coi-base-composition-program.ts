/**
 * The program of `no-coi-base-composition-worker.ts`: the stock list (it imports the stock program
 * module, which a row holds), its shell's absence unless the composition has the shell (`?command`);
 * `?alone`: child processes' and threads' absences too.
 */
import { childProcessAbsent, workerThreadsAbsent } from '../../../packages/io/src/index.ts';
import { list as stock } from '../../../packages/workbench/src/workers/no-coi-owner-program.ts';
import type { NoCoiOwnerProgramList } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';
import { execOnly } from './no-coi-exec-only.ts';

export { check, install } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';

const { searchParams } = new URL(self.location.href);
const alone = [childProcessAbsent, workerThreadsAbsent];

export const list: NoCoiOwnerProgramList = searchParams.has('command')
  ? stock
  : {
      ...stock,
      installShell: execOnly,
      ...(searchParams.has('alone')
        ? {
            builtins: stock.builtins.map(
              (group) => alone.find(({ capability }) => capability === group.capability) ?? group,
            ),
          }
        : {}),
    };
