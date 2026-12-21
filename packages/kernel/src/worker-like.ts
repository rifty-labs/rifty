/**
 * Structural Worker interface + test-only factory hook for `spawn-worker.ts`.
 *
 * Separate module to keep spawn under the ADR-0024 file-size budget. Not
 * re-exported via `src/index.ts`: callers outside the kernel treat the
 * Worker boundary as opaque.
 */

import type { SyncRpcCallerContext } from './ipc/sync-dispatch.ts';

/**
 * Structural subset of DOM `Worker` that `spawnKernelWorker` touches.
 * Declared here so it's testable in Node (no `Worker` global) without a
 * `lib.dom`-wide dependency leak.
 */
export interface WorkerLike {
  postMessage(message: unknown, transfer?: ReadonlyArray<Transferable>): void;
  terminate(): void;
  addEventListener(type: string, listener: (ev: MessageEvent) => void): void;
  removeEventListener(type: string, listener: (ev: MessageEvent) => void): void;
}

/** Test-only factory: substitutes a stub for `new Worker(url, opts)`. */
export type WorkerFactory = (url: string | URL) => WorkerLike;

/** Host-installed worker acquisition & init hooks (e.g. standby pool / owner bridge). */
export interface KernelWorkerHostHooks {
  acquireWorker?(url: string | URL, entryUrl?: string): WorkerLike;
  prepareInit?(
    init: Record<string, unknown>,
    transfer: Transferable[],
    callerContext: SyncRpcCallerContext,
  ): void;
}

let workerFactoryForTests: WorkerFactory | null = null;
let workerHostHooks: KernelWorkerHostHooks | null = null;

/** Test-only: install a stub factory used in place of `new Worker(...)`. */
export function setWorkerFactoryForTests(factory: WorkerFactory): void {
  workerFactoryForTests = factory;
}

/** Test-only: revert to the real `new Worker(...)` constructor. */
export function clearWorkerFactoryForTests(): void {
  workerFactoryForTests = null;
}

/** Host-side hook for pre-warmed standby workers and direct owner-bridge channels. */
export function setKernelWorkerHostHooks(hooks: KernelWorkerHostHooks | null): void {
  workerHostHooks = hooks;
}

export function getKernelWorkerHostHooks(): KernelWorkerHostHooks | null {
  return workerHostHooks;
}

/**
 * Construct a {@link WorkerLike}: the test stub if installed via
 * {@link setWorkerFactoryForTests}, else the host hook if installed, else a
 * real DOM `Worker` (which must exist in the runtime calling `spawnKernelWorker`).
 */
export function makeKernelWorker(url: string | URL, entryUrl?: string): WorkerLike {
  if (workerFactoryForTests !== null) return workerFactoryForTests(url);
  if (workerHostHooks?.acquireWorker !== undefined) {
    return workerHostHooks.acquireWorker(url, entryUrl);
  }
  return new Worker(url, { type: 'module' }) as unknown as WorkerLike;
}
