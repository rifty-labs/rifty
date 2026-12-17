import { NotImplementedError } from '@riftydev/io';
import type { createChildProcessBuiltin } from '../builtins/child_process.ts';
import type { KernelWorkers } from '../builtins/kernel-workers.ts';
import type { Worker, createWorkerThreadsModule } from '../builtins/worker_threads.ts';

/**
 * What a builtin group hands to code that runs in realms without it (`builtins/groups`).
 * Unset: the realm does not carry the group. Importing the module here instead would ship it.
 */
interface GroupHooks {
  /** The loader gives each program its own `child_process`. */
  childProcess?: {
    readonly module: Record<string, unknown>;
    readonly forLoader: typeof createChildProcessBuiltin;
  };
  /** A same-realm child holds its parent open for the threads it starts. */
  workerThreads?: {
    readonly module: Record<string, unknown>;
    readonly Worker: typeof Worker;
    readonly create: typeof createWorkerThreadsModule;
  };
  /** Children, threads and blocking calls in kernel Workers; set with the node-entry worker URL. */
  kernelWorkers?: KernelWorkers;
  /** A program required `child_process`: this realm answers its children's blocking calls. */
  childProcessRequired?: true;
  /** The QuickJS engine, loaded before a program that selected it runs. */
  loadQuickjs?: () => Promise<unknown>;
}

export const groupHooks: GroupHooks = {};

/** For a realm already known to start kernel Workers: one without their code is a wiring error. */
export function kernelWorkers(): KernelWorkers {
  if (groupHooks.kernelWorkers !== undefined) return groupHooks.kernelWorkers;
  throw new NotImplementedError(
    'kernelWorkers',
    'this realm runs with kernel Workers and its entry did not bring their code: call configureNodeEntryWorker(...) from @riftydev/runtime-js/builtins/node-entry-url at boot',
  );
}
