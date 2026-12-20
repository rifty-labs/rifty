/**
 * The child module of the frontend-build set without zlib
 * (`no-coi-frontend-build-no-zlib-worker.ts`): `no-coi-frontend-build-child.ts` with `zlibAbsent`
 * in zlib's place. Every other line follows that module. The owner caches it, so what it imports
 * counts in the owner's rows.
 */
import {
  registerBuiltins,
  vmAbsent,
  wasiAbsent,
  zlibAbsent,
} from '../../../packages/io/src/index.ts';
import { netBuiltins } from '../../../packages/net/src/builtins.ts';
import { installHttpRegistry } from '../../../packages/net/src/index.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { childProcessBuiltins } from '../../../packages/runtime-js/src/builtins/groups/child-process.ts';
import { workerThreadsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/worker-threads.ts';
import { installNoCoiChildWorker } from '../../../packages/runtime-js/src/internal/index.ts';
import { installProjectShell } from '../../../packages/workbench/src/workers/no-coi-project-shell.ts';
import type { PreparedTwins } from '../../../packages/workbench/src/workers/no-coi-twin-rules.ts';

export function startFrontendBuildChild(): void {
  registerBuiltins([
    baseBuiltins,
    childProcessBuiltins,
    workerThreadsBuiltins,
    vmAbsent,
    wasiAbsent,
    zlibAbsent,
    netBuiltins,
  ]);
  installProjectShell();
  installNoCoiChildWorker(installHttpRegistry, async (call, cwd, entry) => {
    const { invocationTwins } = await import(
      '../../../packages/workbench/src/workers/no-coi-twin-rules.ts'
    );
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
