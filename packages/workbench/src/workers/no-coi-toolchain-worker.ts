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

import type { PreparedTwins } from './no-coi-twin-rules.ts';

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
  installNoCoiChildWorker(installHttpRegistry, async (call, cwd, entry) => {
    const { invocationTwins } = await import('./no-coi-twin-rules.ts');
    return invocationTwins((name, version) => {
      let request: unknown = { cwd, entry, name, version };
      for (;;) {
        const reply = call('twin.prepare', request) as PreparedTwins | number;
        if (typeof reply !== 'number') return reply;
        request = reply;
      }
    });
  });
else void import('./no-coi-toolchain-owner.ts');
