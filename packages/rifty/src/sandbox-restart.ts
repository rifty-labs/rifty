import type { ToolchainRuntimeController } from '@riftydev/runtime-js/internal';

export function restartBusyError(): Error {
  const error = new Error('sandbox restart is already active');
  error.name = 'SandboxRestartBusyError';
  return error;
}

/** `restart()`/`stopResident()` wait at most this long, from the call, for the old Worker to answer. */
export const RESTART_LIVENESS_TIMEOUT_MS = 1_000;
/** Total bound on the storage flush of `restart()`/`stopResident()`, from the call (= vfs report timeout, ADR-0358). */
export const RESTART_FLUSH_TIMEOUT_MS = 30_000;

const crashed = new WeakSet<ToolchainRuntimeController>();
/** From the sandbox's own `exit` (error) listener, which runs before the caller's: `isReady()` is still true there. */
export function markCrashed(target: ToolchainRuntimeController): void {
  crashed.add(target);
}

/**
 * Before public `restart()` or a stop (`stopResident()`, runBin retirement) disposes the old
 * Worker (the project replacement and `dispose()` do not wait: backlog
 * `restart-loses-unbarriered-opfs-guest-writes`). true = what it holds is on disk, or nothing to
 * wait for, returned synchronously (memory storage; a Worker that never finished its handshake
 * ran no guest code). A gone OPFS Worker (crashed, disposed) = unflushed: nothing vouches for it.
 * Page-side bounds: an unanswered probe = a wedged realm; storage past the total = unflushed.
 * Busy (a resident's launch refuses fs) or any rejection = unflushed.
 */
export function flushBeforeRestart(target: ToolchainRuntimeController): boolean | Promise<boolean> {
  if (backend(target) !== 'opfs') return true;
  if (!target.isReady() || crashed.has(target)) return false;
  return flushOpfs(target);
}

async function flushOpfs(target: ToolchainRuntimeController): Promise<boolean> {
  const timers: ReturnType<typeof setTimeout>[] = [];
  const after = (ms: number) =>
    new Promise<false>((resolve) => timers.push(setTimeout(resolve, ms, false)));
  const total = after(RESTART_FLUSH_TIMEOUT_MS);
  try {
    // Cheapest answer that proves the message loop runs; a resident's launch refuses it as busy.
    const probe = target.fs.stat('/').then(
      () => true,
      () => false,
    );
    if (!(await Promise.race([probe, after(RESTART_LIVENESS_TIMEOUT_MS)]))) return false;
    const flush = target.fs.flush().then(
      (receipt) => receipt.persistence === 'flushed',
      () => false,
    );
    return await Promise.race([flush, total]);
  } finally {
    for (const timer of timers) clearTimeout(timer);
  }
}

function backend(target: ToolchainRuntimeController): 'opfs' | 'memory' | null {
  try {
    return target.toolchainVfs.backend;
  } catch {
    return null; // Handshake never finished: no op was admitted, nothing to flush.
  }
}
