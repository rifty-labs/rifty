/**
 * The frontend-build set's owner program module (`no-coi-frontend-build-start.ts`): base, child
 * processes, threads, zlib, the absences of readline, web streams, vm, WASI and net (so no `net` part), child processes'
 * exec without the shell, Node's fetch's absence, and what the item 5 cut has not taken out yet. Each cut deletes its line,
 * or puts its absence group there, here and in the set's child module
 * (`no-coi-frontend-build-child.ts`). zlib's group, or `zlibAbsent`, and the shell where the set has
 * it, come from the set's entry.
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
import { noCoiWorkerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads-no-coi';

// Apart from the groups: sorted in, it would evaluate before them.
import { installChildCommandExecutor, noCoiNpmImageUrl } from '@riftydev/runtime-js/internal';
import { createExecChildCommands } from '@riftydev/shell/internal/exec-commands';
import type { NoCoiOwnerProgramList } from '@riftydev/workbench/internal/no-coi/program';

export { check, install } from '@riftydev/workbench/internal/no-coi/program';

export function list(
  zlib: BuiltinGroup,
  shell: NoCoiOwnerProgramList['installShell'] | undefined,
): NoCoiOwnerProgramList {
  return {
    builtins: [
      baseBuiltins,
      childProcessBuiltins,
      noCoiWorkerThreadsBuiltins,
      readlineAbsent,
      webStreamsAbsent,
      vmAbsent,
      wasiAbsent,
      zlib,
      netAbsent,
    ],
    // No shell (row 5): a file still execs; `sh` and sh's commands refuse naming 'shell'.
    installShell:
      shell ??
      Object.assign(
        () =>
          installChildCommandExecutor(
            createExecChildCommands({ externalNpx: () => noCoiNpmImageUrl() !== undefined }),
          ),
        { absent: true } as const,
      ),
    net: undefined,
    // No Node fetch (cut U1): its globals are stand-ins naming 'fetch'.
    fetch: fetchAbsent,
  };
}
