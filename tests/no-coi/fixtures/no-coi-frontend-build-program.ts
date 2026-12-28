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
} from '../../../packages/io/src/index.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { childProcessBuiltins } from '../../../packages/runtime-js/src/builtins/groups/child-process.ts';
import { workerThreadsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/worker-threads.ts';
import {
  installChildCommandExecutor,
  noCoiNpmImageUrl,
} from '../../../packages/runtime-js/src/internal/index.ts';
import { createExecChildCommands } from '../../../packages/shell/src/exec-commands.ts';
import type { NoCoiOwnerProgramList } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';

export { check, install } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';

export function list(
  zlib: BuiltinGroup,
  shell: NoCoiOwnerProgramList['installShell'] | undefined,
): NoCoiOwnerProgramList {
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
