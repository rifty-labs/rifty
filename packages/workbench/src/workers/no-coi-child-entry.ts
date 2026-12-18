import { installHttpRegistry } from '@riftydev/net';
import { registerNetBuiltins } from '@riftydev/net/register-builtins';
import { installNoCoiChildWorker } from '@riftydev/runtime-js/internal';
import { installProjectShell } from './no-coi-project-shell.ts';
import type { PreparedTwins } from './no-coi-twin-rules.ts';

/** A call, not module code: the owner's realm loads this module too, only to have it cached. */
export function startNoCoiChild(): void {
  registerNetBuiltins();
  installProjectShell();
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
}
