import { registerBuiltins } from '@riftydev/io';
import { installHttpRegistry, portsHoldLoop } from '@riftydev/net';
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
import { installProjectShell } from './no-coi-project-shell.ts';
import { serveProgramPorts } from './no-coi-served-ports.ts';
import type { PreparedTwins } from './no-coi-twin-rules.ts';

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
  serveProgramPorts();
  installNoCoiChildWorker(
    installHttpRegistry,
    nodeFetch,
    portsHoldLoop,
    async (call, cwd, entry) => {
      const { invocationTwins } = await import('./no-coi-twin-rules.ts');
      return invocationTwins((name, version) => {
        let request: unknown = { cwd, entry, name, version };
        for (;;) {
          const reply = call('twin.prepare', request) as PreparedTwins | number;
          if (typeof reply !== 'number') return reply;
          request = reply;
        }
      });
    },
  );
}
