/// <reference lib="webworker" />
import { registerBuiltins } from '@riftydev/io';
import { installHttpRegistry } from '@riftydev/net';
import { netBuiltins } from '@riftydev/net/builtins';
import { baseBuiltins } from '@riftydev/runtime-js/builtins/groups/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/builtins/groups/child-process';
import { vmBuiltins } from '@riftydev/runtime-js/builtins/groups/vm';
import { wasiBuiltins } from '@riftydev/runtime-js/builtins/groups/wasi';
import { workerThreadsBuiltins } from '@riftydev/runtime-js/builtins/groups/worker-threads';
import {
  NO_COI_CHILD_NAME,
  installChildCommandExecutor,
  installNoCoiChildWorker,
} from '@riftydev/runtime-js/internal';
import { createShellChildCommands } from '@riftydev/shell/child-commands';

declare const self: DedicatedWorkerGlobalScope;
registerBuiltins([
  netBuiltins,
  baseBuiltins,
  childProcessBuiltins,
  workerThreadsBuiltins,
  vmBuiltins,
  wasiBuiltins,
]);
// Owner and child alike: `/bin/sh` is the rifty shell over the realm's sync mirror (ADR-0595).
installChildCommandExecutor(createShellChildCommands());
if (self.name === NO_COI_CHILD_NAME) installNoCoiChildWorker(installHttpRegistry);
else void import('./no-coi-toolchain-owner.ts');
