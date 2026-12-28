/**
 * The child of `no-coi-base-composition-worker.ts`: the stock child's composition, twin preparation's
 * absence, and the shell's absence unless the composition has the shell (`?command`).
 */
import { type NoCoiChildComposition, installNoCoiChildWorker } from '@riftydev/runtime-js/internal';
import { composition as stock } from '../../../packages/workbench/src/workers/no-coi-child-entry.ts';
import { execOnly } from './no-coi-exec-only.ts';

const command = new URL(self.location.href).searchParams.has('command');

export const composition: NoCoiChildComposition = {
  ...stock,
  ...(command ? {} : { installShell: execOnly }),
  prepareTwins: Object.assign(
    async () =>
      (await import('@riftydev/workbench/internal/no-coi/native-twins-absent-child')).twinsAbsent,
    {
      absent: true,
    } as const,
  ),
};

export function startBaseCompositionChild(): void {
  installNoCoiChildWorker(composition);
}
