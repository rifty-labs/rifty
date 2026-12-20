/**
 * The frontend-build set's owner program module (`no-coi-frontend-build-worker.ts`): base, child
 * processes, threads, zlib, and what the item 5 cut has not taken out yet. Each cut deletes its line
 * here and in the set's child module (`no-coi-frontend-build-child.ts`).
 */
import { netBuiltins } from '../../../packages/net/src/builtins.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { childProcessBuiltins } from '../../../packages/runtime-js/src/builtins/groups/child-process.ts';
import { vmBuiltins } from '../../../packages/runtime-js/src/builtins/groups/vm.ts';
import { wasiBuiltins } from '../../../packages/runtime-js/src/builtins/groups/wasi.ts';
import { workerThreadsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/worker-threads.ts';
import { zlibBuiltins } from '../../../packages/runtime-js/src/builtins/groups/zlib.ts';
import { install as installProgram } from '../../../packages/workbench/src/workers/no-coi-owner-program.ts';
import { installProjectShell } from '../../../packages/workbench/src/workers/no-coi-project-shell.ts';

export function install() {
  return installProgram({
    builtins: [
      baseBuiltins,
      childProcessBuiltins,
      workerThreadsBuiltins,
      vmBuiltins, // row 3
      wasiBuiltins, // row 3
      zlibBuiltins,
      netBuiltins, // row 4
    ],
    installShell: installProjectShell, // row 5
  });
}
