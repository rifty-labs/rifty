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
import { realmHeld } from '@riftydev/net/internal/builtins';
import { noCoiCaller, noCoiNpmImageUrl } from '@riftydev/runtime-js/internal';
import { NPM_INSTALL, NPM_MOUNT, isNpmEntry } from '../glue/npm-entry.ts';
import { installProjectShell, originalNpm } from './no-coi-project-shell.ts';
import type { PreparedTwins } from './no-coi-twin-rules.ts';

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
  shell: {
    capability: 'shell',
    install: installProjectShell,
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
  },
  fetch: nodeFetch,
  net: noCoiNet,
  twins: {
    capability: 'native-twins',
    owner: undefined as never,
    launch: async (call, cwd, entry) => {
      const [{ invocationTwins }] = await Promise.all([import('./no-coi-twin-rules.ts'), realmHeld()]);
      return invocationTwins((name, version) => {
        let request: unknown = { cwd, entry, name, version };
        for (;;) {
          const reply = call('twin.prepare', request) as PreparedTwins | number;
          if (typeof reply !== 'number') return reply;
          request = reply;
        }
      });
    },
  },
};

/**
 * The starter, for the dispatch to call with `composition`: the owner's realm loads this module too.
 * A binding, not a re-export: tsup's Rollup pass writes that as a second import of runtime-js.
 */
export const installNoCoiChildWorker: typeof installChild = installChild;
