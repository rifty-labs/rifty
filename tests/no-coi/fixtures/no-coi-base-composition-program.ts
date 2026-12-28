/**
 * The program of `no-coi-base-composition-worker.ts`: the stock list (it imports the stock program
 * module, which a row holds), its shell's absence unless the composition has the shell (`?command`).
 */
import { list as stock } from '../../../packages/workbench/src/workers/no-coi-owner-program.ts';
import type { NoCoiOwnerProgramList } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';
import { execOnly } from './no-coi-exec-only.ts';

export { check, install } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';

export const list: NoCoiOwnerProgramList = new URL(self.location.href).searchParams.has('command')
  ? stock
  : { ...stock, installShell: execOnly };
