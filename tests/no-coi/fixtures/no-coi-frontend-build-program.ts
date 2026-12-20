/**
 * The frontend-build set's owner program module (`no-coi-frontend-build-worker.ts`): base, child
 * processes, threads, zlib, the absences of vm and WASI, child processes' exec without the shell,
 * and what the item 5 cut has not taken out yet. Each cut deletes its line, or puts its absence
 * group there, here and in the set's child module (`no-coi-frontend-build-child.ts`).
 */
import { vmAbsent, wasiAbsent } from '../../../packages/io/src/index.ts';
import { netBuiltins } from '../../../packages/net/src/builtins.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { childProcessBuiltins } from '../../../packages/runtime-js/src/builtins/groups/child-process.ts';
import { workerThreadsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/worker-threads.ts';
import { zlibBuiltins } from '../../../packages/runtime-js/src/builtins/groups/zlib.ts';
import {
  installChildCommandExecutor,
  noCoiNpmImageUrl,
} from '../../../packages/runtime-js/src/internal/index.ts';
import { createExecChildCommands } from '../../../packages/shell/src/exec-commands.ts';
import { install as installProgram } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';

export function install() {
  return installProgram({
    builtins: [
      baseBuiltins,
      childProcessBuiltins,
      workerThreadsBuiltins,
      vmAbsent,
      wasiAbsent,
      zlibBuiltins,
      netBuiltins, // row 4
    ],
    // No shell (row 5): a file still execs; `sh` and sh's commands refuse naming 'shell'.
    installShell: () =>
      installChildCommandExecutor(
        createExecChildCommands({ externalNpx: () => noCoiNpmImageUrl() !== undefined }),
      ),
  });
}
