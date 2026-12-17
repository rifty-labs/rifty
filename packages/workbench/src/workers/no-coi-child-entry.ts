import { installHttpRegistry } from '@riftydev/net';
import { registerNetBuiltins } from '@riftydev/net/register-builtins';
import { installChildCommandExecutor } from '@riftydev/runtime-js';
import { installNoCoiChildWorker } from '@riftydev/runtime-js/internal';
import { createShellChildCommands } from '@riftydev/shell/child-commands';

/** A call, not module code: the owner's realm loads this module too, only to have it cached. */
export function startNoCoiChild(): void {
  registerNetBuiltins();
  // As in the owner: `/bin/sh` is the rifty shell over the realm's sync mirror (ADR-0595).
  installChildCommandExecutor(createShellChildCommands());
  installNoCoiChildWorker(installHttpRegistry);
}
