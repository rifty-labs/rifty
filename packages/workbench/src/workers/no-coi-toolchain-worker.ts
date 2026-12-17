/// <reference lib="webworker" />
import { registerBuiltins } from '@riftydev/io';
import { installHttpRegistry } from '@riftydev/net';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import {
  NO_COI_CHILD_NAME,
  assertProjectCommand,
  installChildCommandExecutor,
  installNoCoiChildWorker,
  noCoiNpmImageUrl,
} from '@riftydev/runtime-js/internal';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/internal/builtins/child-process';
import { vmBuiltins } from '@riftydev/runtime-js/internal/builtins/vm';
import { wasiBuiltins } from '@riftydev/runtime-js/internal/builtins/wasi';
import { workerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads';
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
installChildCommandExecutor(
  createShellChildCommands({
    assertCommand: (name) => assertProjectCommand(name),
    externalNpx: () => noCoiNpmImageUrl() !== undefined,
  }),
);
if (self.name === NO_COI_CHILD_NAME) installNoCoiChildWorker(installHttpRegistry);
else void import('./no-coi-toolchain-owner.ts');
