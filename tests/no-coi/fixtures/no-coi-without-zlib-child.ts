/** The child of `no-coi-without-zlib-worker.ts`: `no-coi-child-entry.ts` with `zlibAbsent` for `zlibBuiltins`. */
import { registerBuiltins, zlibAbsent } from '../../../packages/io/src/index.ts';
import { netBuiltins } from '../../../packages/net/src/builtins.ts';
import { installHttpRegistry, portsHoldLoop } from '../../../packages/net/src/index.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { childProcessBuiltins } from '../../../packages/runtime-js/src/builtins/groups/child-process.ts';
import { readlineBuiltins } from '../../../packages/runtime-js/src/builtins/groups/readline.ts';
import { vmBuiltins } from '../../../packages/runtime-js/src/builtins/groups/vm.ts';
import { wasiBuiltins } from '../../../packages/runtime-js/src/builtins/groups/wasi.ts';
import { workerThreadsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/worker-threads.ts';
import { installNoCoiChildWorker } from '../../../packages/runtime-js/src/internal/index.ts';
import { nodeFetch } from '../../../packages/runtime-js/src/worker-realm.ts';
import { childTwins } from '../../../packages/workbench/src/workers/no-coi-child-twins.ts';
import { installProjectShell } from '../../../packages/workbench/src/workers/no-coi-project-shell.ts';

registerBuiltins([
  baseBuiltins,
  childProcessBuiltins,
  workerThreadsBuiltins,
  readlineBuiltins,
  vmBuiltins,
  wasiBuiltins,
  zlibAbsent,
  netBuiltins,
]);
installProjectShell();
installNoCoiChildWorker(installHttpRegistry, nodeFetch, portsHoldLoop, childTwins());
