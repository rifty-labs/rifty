/** The child of `no-coi-without-net-worker.ts`: `no-coi-child-entry.ts` with `netAbsent` for `netBuiltins`. */
import { netAbsent, registerBuiltins } from '../../../packages/io/src/index.ts';
import { installHttpRegistry } from '../../../packages/net/src/index.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { childProcessBuiltins } from '../../../packages/runtime-js/src/builtins/groups/child-process.ts';
import { readlineBuiltins } from '../../../packages/runtime-js/src/builtins/groups/readline.ts';
import { vmBuiltins } from '../../../packages/runtime-js/src/builtins/groups/vm.ts';
import { wasiBuiltins } from '../../../packages/runtime-js/src/builtins/groups/wasi.ts';
import { webStreamsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/web-streams.ts';
import { workerThreadsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/worker-threads.ts';
import { installNoCoiChildWorker } from '../../../packages/runtime-js/src/internal/index.ts';
import { nodeFetch } from '../../../packages/runtime-js/src/worker-realm.ts';
import { installProjectShell } from '../../../packages/workbench/src/workers/no-coi-project-shell.ts';
import type { PreparedTwins } from '../../../packages/workbench/src/workers/no-coi-twin-rules.ts';

registerBuiltins([
  baseBuiltins,
  childProcessBuiltins,
  workerThreadsBuiltins,
  readlineBuiltins,
  webStreamsBuiltins,
  vmBuiltins,
  wasiBuiltins,
  netAbsent,
]);
installProjectShell();
installNoCoiChildWorker(installHttpRegistry, nodeFetch, undefined, async (call, cwd, entry) => {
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
