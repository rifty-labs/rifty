import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { createChildProcessBuiltin, processCommandIo } from '../builtins/child_process.ts';
import type { KernelWorkers } from '../builtins/kernel-workers.ts';
import type { ThreadRealms } from '../builtins/thread-realms.ts';
import type { Worker, createWorkerThreadsModule } from '../builtins/worker_threads.ts';
import type zlibModule from '../builtins/zlib.ts';
import type { ModuleLoader } from '../module-loader/loader.ts';

/**
 * What a builtin group hands to code that runs in realms without it (`builtins/groups`).
 * Unset: the realm does not carry the group. Importing the module here instead would ship it.
 */
interface GroupHooks {
  /** The loader gives each program its own `child_process`. */
  childProcess?: {
    readonly module: Record<string, unknown>;
    readonly forLoader: typeof createChildProcessBuiltin;
    /** This process as a sh file's (ADR-0618). */
    readonly commandIo: typeof processCommandIo;
  };
  /** A same-realm child holds its parent open for the threads it starts. */
  workerThreads?: {
    readonly module: Record<string, unknown>;
    readonly Worker: typeof Worker;
    readonly create: typeof createWorkerThreadsModule;
  };
  /** Children in kernel Workers; set with the node-entry worker URL. */
  kernelWorkers?: KernelWorkers;
  /** Threads in Worker realms: kernel Workers with isolation, the owner's Workers without. */
  threadRealms?: ThreadRealms;
  /** Without isolation: the program is over, so are its threads (no process table has them). */
  endThreads?: () => void;
  /** Without isolation: a refusal that leaves the program waiting in vain. */
  refusalLeft?: () => unknown;
  /** The QuickJS engine, loaded before a program that selected it runs. */
  loadQuickjs?: () => Promise<unknown>;
  /** Each process's own `node:zlib`: the root one per rebind, a same-realm child's. */
  zlib?: typeof zlibModule;
  /** `node --test`, and each program's own `node:test`. */
  nodeTest?: {
    readonly builtins: Record<string, () => unknown>;
    main(preloads: () => void): void;
    /** Whether the program has its runner. */
    asked(): boolean;
    /** The program ended, its realm runs on. */
    end(): void;
  };
  /** Of the Node program started last: a runner made for it imports the program's files. */
  programLoader?: ModuleLoader;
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

/** For a realm already known to start its threads in Workers. */
export function threadRealms(): ThreadRealms {
  if (groupHooks.threadRealms !== undefined) return groupHooks.threadRealms;
  throw new NotImplementedError(
    'threadRealms',
    'this realm starts threads in Workers and its entry did not bring their code',
  );
}

/** Before the realm's next program: the threads of the last one end here. */
export function endProgramThreads(): void {
  groupHooks.endThreads?.();
}
