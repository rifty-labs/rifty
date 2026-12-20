/**
 * The child of `no-coi-frontend-build-worker.ts`: `no-coi-child-entry.ts` from sources, less what
 * the cut took out. The set's owner caches it as its composition's child entry, so every group it lists
 * is in the owner's requests; each item 5 cut deletes its line, or puts its absence group there, here
 * too. zlib's group, or `zlibAbsent`, comes from the worker's URL.
 */
import {
  type BuiltinGroup,
  registerBuiltins,
  vmAbsent,
  wasiAbsent,
} from '../../../packages/io/src/index.ts';
import { netBuiltins } from '../../../packages/net/src/builtins.ts';
import { installHttpRegistry } from '../../../packages/net/src/index.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { childProcessBuiltins } from '../../../packages/runtime-js/src/builtins/groups/child-process.ts';
import { workerThreadsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/worker-threads.ts';
import { installNoCoiChildWorker } from '../../../packages/runtime-js/src/internal/index.ts';
import { installProjectShell } from '../../../packages/workbench/src/workers/no-coi-project-shell.ts';
import type { PreparedTwins } from '../../../packages/workbench/src/workers/no-coi-twin-rules.ts';

export function startFrontendBuildChild(zlib: BuiltinGroup): void {
  registerBuiltins([
    baseBuiltins,
    childProcessBuiltins,
    workerThreadsBuiltins,
    vmAbsent,
    wasiAbsent,
    zlib,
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
