import { registerBuiltins } from '@riftydev/io';
import { installHttpRegistry } from '@riftydev/net';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { installNoCoiChildWorker } from '@riftydev/runtime-js/internal';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/internal/builtins/child-process';
import { readlineBuiltins } from '@riftydev/runtime-js/internal/builtins/readline';
import { vmBuiltins } from '@riftydev/runtime-js/internal/builtins/vm';
import { wasiBuiltins } from '@riftydev/runtime-js/internal/builtins/wasi';
import { workerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads';
import { zlibBuiltins } from '@riftydev/runtime-js/internal/builtins/zlib';
import { nodeFetch } from '@riftydev/runtime-js/internal/worker-realm';
import { childTwins } from './no-coi-child-twins.ts';
import { installProjectShell } from './no-coi-project-shell.ts';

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
  installNoCoiChildWorker(installHttpRegistry, nodeFetch, childTwins);
}
