import type { createChildProcessBuiltin } from '../builtins/child_process.ts';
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
  /** The QuickJS engine, loaded before a program that selected it runs. */
  loadQuickjs?: () => Promise<unknown>;
}

export const groupHooks: GroupHooks = {};
