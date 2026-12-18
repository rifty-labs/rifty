/**
 * Where this realm's kernel Workers come from. `setKernelWorkerUrl` fills it: the URL and, with it,
 * the code that starts such a Worker and talks to it over SharedArrayBuffer. A bundle in which
 * nothing calls that setter holds neither, and its process manager says so.
 */

import { NotImplementedError } from '@riftydev/io';
import type { startInheritedWorker } from './inherited-worker.ts';
import type { WorkerProcessHandle } from './process-handle.ts';
import type { WorkerProcessLaunch, WorkerProcessTable } from './process-record.ts';

interface WorkerProcesses {
  start(table: WorkerProcessTable, launch: WorkerProcessLaunch): WorkerProcessHandle;
  readonly startInherited: typeof startInheritedWorker;
}

export const kernelWorker: {
  url: string | URL | null;
  processes: WorkerProcesses | null;
} = { url: null, processes: null };

export function kernelWorkerNotConfigured(): NotImplementedError {
  return new NotImplementedError(
    'kernel.spawnWorker',
    'kernelWorkerUrl not configured — call setKernelWorkerUrl() at host boot',
  );
}

/**
 * Returns the URL previously configured via `setKernelWorkerUrl`, or
 * `null` if the host hasn't wired it yet. Higher layers (e.g.
 * `child_process.spawn`) use this to choose between the real Worker path
 * and the same-realm fallback per ADR-0011.
 */
export function getKernelWorkerUrl(): string | URL | null {
  return kernelWorker.url;
}
