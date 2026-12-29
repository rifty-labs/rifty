/**
 * The Node list of the frontend-build set (`no-coi-frontend-build-start.ts`), one for both Node
 * realms: base, child processes, threads, zlib (or its absence), the absences of readline, web
 * streams, vm, WASI, net and Node's fetch, the shell's absence (or the shell, where the entry has it)
 * and twin preparation's. Child realms start with it; the owner loads it beside the program core,
 * checks it and runs its programs on it, so every group it lists is in the owner's requests. Each
 * capability once: a group carries its id, every other value is the package's, carrying its own.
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
  type NoCoiShellPart,
  installNoCoiChildWorker as installChild,
} from '@riftydev/runtime-js/internal';
import { nativeTwinsAbsent } from '@riftydev/workbench/internal/no-coi/native-twins-absent-part';
import type { NoCoiNodeComposition } from '@riftydev/workbench/internal/no-coi/owner';
import { noCoiShellAbsent } from '@riftydev/workbench/internal/no-coi/shell-absent';

export function composition(
  zlib: BuiltinGroup,
  shell: NoCoiShellPart | undefined,
): NoCoiNodeComposition {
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
    shell: shell ?? noCoiShellAbsent,
    // No Node fetch (cut U1): its globals are stand-ins naming 'fetch'.
    fetch: fetchAbsent,
    // No net: no registry route, no resident bin, no port.
    net: undefined,
    // No twin preparation (row 7): its absence, refusing by name where a package needs a twin.
    twins: nativeTwinsAbsent,
  };
}

/**
 * The starter, in a function: Rollup writes a re-export as another import of its chunk, and with a
 * binding (`no-coi-child-entry.ts`) reorders the chunk's imports in a Vite build from these sources.
 */
export function installNoCoiChildWorker(composition: NoCoiChildComposition): void {
  installChild(composition);
}
