import { netBuiltins } from '@riftydev/net/internal/builtins';
import { installNoCoiChildWorker as installChild } from '@riftydev/runtime-js/internal';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/internal/builtins/child-process';
import { nodeTestBuiltins } from '@riftydev/runtime-js/internal/builtins/node-test';
import { readlineBuiltins } from '@riftydev/runtime-js/internal/builtins/readline';
import { vmBuiltins } from '@riftydev/runtime-js/internal/builtins/vm';
import { wasiBuiltins } from '@riftydev/runtime-js/internal/builtins/wasi';
import { webStreamsBuiltins } from '@riftydev/runtime-js/internal/builtins/web-streams';
import { workerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads';
import { zlibBuiltins } from '@riftydev/runtime-js/internal/builtins/zlib';
import { nodeFetch } from '@riftydev/runtime-js/internal/worker-realm';
import type { NoCoiNodeComposition } from './no-coi-owner-composition.ts';
import { noCoiNet } from './no-coi-net.ts';
import { noCoiShell } from './no-coi-project-shell.ts';
import { nativeTwins } from './no-coi-twins-part.ts';

/**
 * Stock's Node list, every capability's part (ADR-0622): one list for both Node realms. Child realms
 * start with it; the owner loads it beside the program core, checks it and runs its programs on it.
 */
export const composition: NoCoiNodeComposition = {
  builtins: [
    baseBuiltins,
    childProcessBuiltins,
    workerThreadsBuiltins,
    readlineBuiltins,
    webStreamsBuiltins,
    vmBuiltins,
    wasiBuiltins,
    zlibBuiltins,
    nodeTestBuiltins,
    netBuiltins,
  ],
  shell: noCoiShell,
  fetch: nodeFetch,
  net: noCoiNet,
  twins: nativeTwins,
};

/**
 * The starter, for the dispatch to call with `composition`: the owner's realm loads this module too.
 * A binding, not a re-export: tsup's Rollup pass writes that as a second import of runtime-js.
 */
export const installNoCoiChildWorker: typeof installChild = installChild;
