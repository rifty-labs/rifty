/**
 * What `child_process` and `worker_threads` run only in a realm that starts kernel Workers
 * (SharedArrayBuffer). Both builtins reach it through `group-hooks.ts`, so a worker entry holds it
 * only if it names a node-entry worker (`node-entry-url.ts`) or registers every builtin (`./index.ts`).
 */

import { groupHooks } from '../internal/group-hooks.ts';
import { syncChildHandler } from '../ipc/exec-sync-handler.ts';
import { spawnWorkerChild } from './child_process-kernel.ts';
import { installThreadRealms } from './thread-realms.ts';
import { startKernelRealm } from './worker_threads-kernel.ts';
import {
  adoptThreadPorts,
  portMessageCodec,
  receiveMessageOnPort,
} from './worker_threads-receive.ts';

export interface KernelWorkers {
  readonly spawnChild: typeof spawnWorkerChild;
  readonly answerExecSync: ReturnType<typeof syncChildHandler>;
}

export function installKernelWorkers(): void {
  groupHooks.kernelWorkers ??= {
    spawnChild: spawnWorkerChild,
    answerExecSync: syncChildHandler(),
  };
  installThreadRealms({
    start: startKernelRealm,
    ports: { portMessageCodec, adoptThreadPorts, receiveMessageOnPort },
  });
}
