import { installHttpRegistry } from '@riftydev/net';
import { registerNetBuiltins } from '@riftydev/net/register-builtins';
import { installNoCoiChildWorker } from '@riftydev/runtime-js/internal';
import { installProjectShell } from './no-coi-project-shell.ts';

/** A call, not module code: the owner's realm loads this module too, only to have it cached. */
export function startNoCoiChild(): void {
  registerNetBuiltins();
  installProjectShell();
  installNoCoiChildWorker(installHttpRegistry);
}
