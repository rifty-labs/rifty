import { registerBuiltins } from '@riftydev/io';
import { installHttpRegistry, portsHoldLoop } from '@riftydev/net';
import { netBuiltins, realmHeld } from '@riftydev/net/internal/builtins';
import {
  installNoCoiChildWorker,
  noCoiCaller,
  noCoiNpmImageUrl,
} from '@riftydev/runtime-js/internal';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/internal/builtins/child-process';
import { readlineBuiltins } from '@riftydev/runtime-js/internal/builtins/readline';
import { vmBuiltins } from '@riftydev/runtime-js/internal/builtins/vm';
import { wasiBuiltins } from '@riftydev/runtime-js/internal/builtins/wasi';
import { workerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads';
import { zlibBuiltins } from '@riftydev/runtime-js/internal/builtins/zlib';
import { nodeFetch } from '@riftydev/runtime-js/internal/worker-realm';
import { NPM_INSTALL, NPM_MOUNT, isNpmEntry } from '../glue/npm-entry.ts';
import { childTwins } from './no-coi-child-twins.ts';
import { installProjectShell, originalNpm } from './no-coi-project-shell.ts';

/** A call, not module code: the owner's realm loads this module too, only to have it cached. */
export function startNoCoiChild(): void {
  registerBuiltins([
    baseBuiltins,
    childProcessBuiltins,
    workerThreadsBuiltins,
    readlineBuiltins,
    vmBuiltins,
    wasiBuiltins,
    zlibBuiltins,
    netBuiltins,
  ]);
  installProjectShell();
  installNoCoiChildWorker(
    installHttpRegistry,
    nodeFetch,
    portsHoldLoop,
    childTwins(realmHeld),
    async (entry, call) => {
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
  );
}
