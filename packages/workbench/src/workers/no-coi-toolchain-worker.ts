import { installHttpRegistry } from '@riftydev/net';
import { registerNetBuiltins } from '@riftydev/net/register-builtins';
/// <reference lib="webworker" />
import { installChildCommandExecutor } from '@riftydev/runtime-js';
import {
  NO_COI_CHILD_NAME,
  assertProjectCommand,
  installNoCoiChildWorker,
  noCoiNpmImageUrl,
} from '@riftydev/runtime-js/internal';
import { createShellChildCommands } from '@riftydev/shell/child-commands';

import { type PreparedTwins, invocationTwins } from './no-coi-invocation-scope.ts';
declare const self: DedicatedWorkerGlobalScope;
registerNetBuiltins();
// Owner and child alike: `/bin/sh` is the rifty shell over the realm's sync mirror (ADR-0595).
installChildCommandExecutor(
  createShellChildCommands({
    assertCommand: (name) => assertProjectCommand(name),
    externalNpx: () => noCoiNpmImageUrl() !== undefined,
  }),
);
if (self.name === NO_COI_CHILD_NAME)
  installNoCoiChildWorker(installHttpRegistry, (call, cwd, entry) =>
    invocationTwins((name, version) => {
      let resume = false;
      for (;;) {
        const ready = call('twin.prepare', {
          cwd,
          entry,
          name,
          version,
          resume,
        }) as PreparedTwins | null;
        if (ready !== null) return ready;
        resume = true;
      }
    }),
  );
else void import('./no-coi-toolchain-owner.ts');
