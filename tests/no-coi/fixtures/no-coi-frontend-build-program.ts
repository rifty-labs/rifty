/**
 * The frontend-build set's owner program module (`no-coi-frontend-build-worker.ts`): base, child
 * processes, threads, zlib, the absences of vm and WASI, and what the item 5 cut has not taken out
 * yet. Each cut deletes its line, or puts its absence group there, here and in the set's child module
 * (`no-coi-frontend-build-child.ts`). zlib's group, or `zlibAbsent`, comes from the worker's URL.
 */
import { type BuiltinGroup, vmAbsent, wasiAbsent } from '../../../packages/io/src/index.ts';
import { netBuiltins } from '../../../packages/net/src/builtins.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { childProcessBuiltins } from '../../../packages/runtime-js/src/builtins/groups/child-process.ts';
import { workerThreadsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/worker-threads.ts';
import { install as installProgram } from '../../../packages/workbench/src/workers/no-coi-program-core.ts';
import { installProjectShell } from '../../../packages/workbench/src/workers/no-coi-project-shell.ts';

export function install(zlib: BuiltinGroup) {
  return installProgram({
    builtins: [
      baseBuiltins,
      childProcessBuiltins,
      workerThreadsBuiltins,
      vmAbsent,
      wasiAbsent,
      zlib,
      netBuiltins, // row 4
    ],
    installShell: installProjectShell, // row 5
  });
}
