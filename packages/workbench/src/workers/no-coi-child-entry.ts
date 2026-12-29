import { installHttpRegistry, listPorts, onRegistryChange, portsHoldLoop } from '@riftydev/net';
import { netBuiltins, realmHeld } from '@riftydev/net/internal/builtins';
import {
  type NoCoiChildComposition,
  installNoCoiChildWorker as installChild,
  noCoiCaller,
  noCoiNpmImageUrl,
} from '@riftydev/runtime-js/internal';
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
import { NPM_INSTALL, NPM_MOUNT, isNpmEntry } from '../glue/npm-entry.ts';
import { installProjectShell, originalNpm } from './no-coi-project-shell.ts';
import type { PreparedTwins } from './no-coi-twin-rules.ts';
import { watchPorts } from './port-watch.ts';

/**
 * The stock child's composition, every part (ADR-0622): the owner's realm loads this module too, to
 * have it cached and to check it against its capabilities.
 */
export const composition: NoCoiChildComposition = {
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
  installRegistry: installHttpRegistry,
  fetch: nodeFetch,
  portsHoldLoop,
  watchPorts: (tell) => watchPorts({ listPorts, subscribe: onRegistryChange, post: tell }),
  prepareTwins: async (call, cwd, entry) => {
    const [{ invocationTwins }] = await Promise.all([
      import('./no-coi-twin-rules.ts'),
      realmHeld(),
    ]);
    return invocationTwins((name, version) => {
      let request: unknown = { cwd, entry, name, version };
      for (;;) {
        const reply = call('twin.prepare', request) as PreparedTwins | number;
        if (typeof reply !== 'number') return reply;
        request = reply;
      }
    });
  },
  enterProgram: async (entry, call) => {
    if (originalNpm() || !isNpmEntry(entry)) return undefined;
    const { enterNpm } = await import('./npm-process.ts');
    const mount = () => {
      while (call(NPM_MOUNT, {}) === 'pending');
    };
    return enterNpm(entry, globalThis.process, {
      install: (message) => call(NPM_INSTALL, { ...message, caller: noCoiCaller() }),
      ...(noCoiNpmImageUrl() === undefined ? {} : { mount }),
    });
  },
};

/**
 * The starter, for the dispatch to call with `composition`: the owner's realm loads this module too.
 * A binding, not a re-export: tsup's Rollup pass writes that as a second import of runtime-js.
 */
export const installNoCoiChildWorker: typeof installChild = installChild;
