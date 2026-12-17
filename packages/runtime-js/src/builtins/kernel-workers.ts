/**
 * What `child_process` and `worker_threads` run only in a realm that starts kernel Workers
 * (SharedArrayBuffer). Both builtins reach it through `group-hooks.ts`, so a worker entry holds it
 * only if it names a node-entry worker (`node-entry-url.ts`) or registers every builtin (`./index.ts`).
 */

import { groupHooks } from '../internal/group-hooks.ts';
import {
  ensureExecSyncHandlerInstalled,
  spawnInheritedSync,
  spawnWorkerChild,
} from './child_process-kernel.ts';
import { execSync } from './child_process-sync.ts';
import { KernelThread, kernelThreadPort } from './worker_threads-kernel.ts';

export interface KernelWorkers {
  readonly spawnChild: typeof spawnWorkerChild;
  readonly spawnSync: typeof spawnInheritedSync;
  execSync(...args: Parameters<typeof execSync>): Uint8Array | string;
  readonly installExecSyncHandler: typeof ensureExecSyncHandlerInstalled;
  readonly Thread: typeof KernelThread;
  readonly threadPort: typeof kernelThreadPort;
}

export function installKernelWorkers(): void {
  if (groupHooks.kernelWorkers !== undefined) return;
  groupHooks.kernelWorkers = {
    spawnChild: spawnWorkerChild,
    spawnSync: spawnInheritedSync,
    execSync,
    installExecSyncHandler: ensureExecSyncHandlerInstalled,
    Thread: KernelThread,
    threadPort: kernelThreadPort,
  };
  if (groupHooks.childProcessRequired) ensureExecSyncHandlerInstalled();
}
