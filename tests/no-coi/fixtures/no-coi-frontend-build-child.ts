/**
 * The child of the frontend-build set (`no-coi-frontend-build-start.ts`): `no-coi-child-entry.ts` from sources, less what
 * the cut took out. The set's owner caches it as its composition's child entry and checks it, so every
 * group it lists is in the owner's requests; each item 5 cut deletes its line, or puts its absence
 * group there, here too. zlib's group, or `zlibAbsent`, and the shell where the set has it, come from
 * the set's entry.
 */
import {
  type BuiltinGroup,
  fetchAbsent,
  netAbsent,
  readlineAbsent,
  vmAbsent,
  wasiAbsent,
  webStreamsAbsent,
} from '@riftydev/io';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/internal/builtins/child-process';
import { workerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads';

// Apart from the groups: sorted in, it would evaluate before them.
import {
  type NoCoiChildComposition,
  installChildCommandExecutor,
  installNoCoiChildWorker,
  noCoiNpmImageUrl,
} from '@riftydev/runtime-js/internal';
import { createExecChildCommands } from '@riftydev/shell/internal/exec-commands';

export function composition(
  zlib: BuiltinGroup,
  shell: NoCoiChildComposition['installShell'] | undefined,
): NoCoiChildComposition {
  return {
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
    installShell:
      shell ??
      Object.assign(
        () =>
          installChildCommandExecutor(
            createExecChildCommands({ externalNpx: () => noCoiNpmImageUrl() !== undefined }),
          ),
        { absent: true } as const,
      ),
    // No net: no registry route to install. No Node fetch: its globals' stand-ins. No twin
    // preparation (row 7): its absence, at each launch where the stock child takes its rules module.
    installRegistry: undefined,
    fetch: fetchAbsent,
    portsHoldLoop: undefined,
    watchPorts: undefined,
    prepareTwins: Object.assign(
      async () =>
        (await import('@riftydev/workbench/internal/no-coi/native-twins-absent')).twinsAbsent,
      { absent: true } as const,
    ),
  };
}

export function startFrontendBuildChild(
  zlib: BuiltinGroup,
  shell: NoCoiChildComposition['installShell'] | undefined,
): void {
  installNoCoiChildWorker(composition(zlib, shell));
}
