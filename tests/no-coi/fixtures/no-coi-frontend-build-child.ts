/**
 * The child of the frontend-build set (`no-coi-frontend-build-start.ts`): `no-coi-child-entry.ts` from sources, less what
 * the cut took out. The set's owner caches it as its composition's child entry, so every group it lists
 * is in the owner's requests; each item 5 cut deletes its line, or puts its absence group there, here
 * too. zlib's group, or `zlibAbsent`, comes from the set's entry.
 */
import {
  type BuiltinGroup,
  fetchAbsent,
  netAbsent,
  readlineAbsent,
  vmAbsent,
  wasiAbsent,
  webStreamsAbsent,
} from '../../../packages/io/src/index.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { childProcessBuiltins } from '../../../packages/runtime-js/src/builtins/groups/child-process.ts';
import { workerThreadsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/worker-threads.ts';
import {
  installChildCommandExecutor,
  installNoCoiChildWorker,
  noCoiNpmImageUrl,
} from '../../../packages/runtime-js/src/internal/index.ts';
import { createExecChildCommands } from '../../../packages/shell/src/exec-commands.ts';

export function startFrontendBuildChild(zlib: BuiltinGroup): void {
  installNoCoiChildWorker({
    builtins: [
      baseBuiltins,
      childProcessBuiltins,
      workerThreadsBuiltins,
      readlineAbsent,
      webStreamsAbsent,
      vmAbsent,
      wasiAbsent,
      zlib,
      netAbsent,
    ],
    // No shell (row 5), as the owner's; `npx` is the npm image's when there is one, as stock's.
    installShell: () =>
      installChildCommandExecutor(
        createExecChildCommands({ externalNpx: () => noCoiNpmImageUrl() !== undefined }),
      ),
    // No net: no registry route to install. No Node fetch: its globals' stand-ins. No twin
    // preparation (row 7): its absence, at each launch where the stock child takes its rules module.
    installRegistry: undefined,
    fetch: fetchAbsent,
    portsHoldLoop: undefined,
    watchPorts: undefined,
    prepareTwins: async () => (await import('./no-coi-twins-absent.ts')).twinsAbsent,
  });
}
