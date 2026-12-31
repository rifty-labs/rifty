/**
 * What runs a Node program in the stock no-COI owner: every builtin group, in
 * `module.builtinModules`' order (ADR-0616 §6), the shell, net and Node's fetch, over `no-coi-program-core.ts`. The
 * owner fetches it from its start, beside opening; ready never waits for it (ADR-0620, ADR-0622).
 */
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/internal/builtins/child-process';
import { nodeTestBuiltins } from '@riftydev/runtime-js/internal/builtins/node-test';
import { readlineBuiltins } from '@riftydev/runtime-js/internal/builtins/readline';
import { vmBuiltins } from '@riftydev/runtime-js/internal/builtins/vm';
import { wasiBuiltins } from '@riftydev/runtime-js/internal/builtins/wasi';
import { webStreamsBuiltins } from '@riftydev/runtime-js/internal/builtins/web-streams';
import { noCoiWorkerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads-no-coi';
import { zlibBuiltins } from '@riftydev/runtime-js/internal/builtins/zlib';
import { nodeFetch } from '@riftydev/runtime-js/internal/worker-realm';
import { noCoiNet } from './no-coi-net.ts';
import { type NoCoiOwnerProgramList, check, install } from './no-coi-program-core.ts';
import { installProjectShell } from './no-coi-project-shell.ts';

// Not `export … from` here: the core would evaluate after the shell.
export { check, install };

export const list: NoCoiOwnerProgramList = {
  builtins: [
    baseBuiltins,
    childProcessBuiltins,
    noCoiWorkerThreadsBuiltins,
    readlineBuiltins,
    webStreamsBuiltins,
    vmBuiltins,
    wasiBuiltins,
    zlibBuiltins,
    nodeTestBuiltins,
    netBuiltins,
  ],
  installShell: installProjectShell,
  net: noCoiNet,
  fetch: nodeFetch,
};
