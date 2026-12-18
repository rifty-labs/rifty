/**
 * Module-level singletons behind every kernel-spawned Worker: the realm's RPC handlers, and the
 * {@link SyncRpcDispatcher} that serves them over SharedArrayBuffer rings.
 *
 * Singleton (not per-child) to avoid N busy-poll `setInterval(1ms)` timers
 * on the main realm — one instance serves many rings (ADR-0011 phase 3).
 *
 * ADR-0039: ships with no pre-registered handlers and no recursive-spawn
 * wiring; both moved to `@riftydev/runtime-js`. Higher layers register
 * methods via `getKernelDispatcher().register(method, handler)` at boot.
 */

import { SyncRpcDispatcher } from './sync-dispatch.ts';
import { SyncRpcHandlers } from './sync-handlers.ts';

let kernelHandlers: SyncRpcHandlers | null = null;
let kernelDispatcher: SyncRpcDispatcher | null = null;

/** The realm's handler table alone: all a realm without rings uses, so all its bundle holds. */
export function getKernelHandlers(): SyncRpcHandlers {
  kernelHandlers ??= new SyncRpcHandlers();
  return kernelHandlers;
}

/**
 * Returns the shared dispatcher, lazily constructing it on first call.
 * Thin generic registry — the kernel registers no methods itself; higher
 * layers install their handlers explicitly.
 */
export function getKernelDispatcher(): SyncRpcDispatcher {
  kernelDispatcher ??= new SyncRpcDispatcher({}, getKernelHandlers());
  return kernelDispatcher;
}

/**
 * Test-only: drop the singletons so the next call recreates them. Detaches
 * every still-attached ring so the previous instance's timer dies with it.
 */
export function clearKernelDispatcher(): void {
  kernelDispatcher?.detachAll();
  kernelDispatcher = null;
  kernelHandlers = null;
}
