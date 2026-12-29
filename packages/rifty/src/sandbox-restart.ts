import type { ToolchainRuntimeController } from '@riftydev/runtime-js/internal';

export function restartBusyError(): Error {
  const error = new Error('sandbox restart is already active');
  error.name = 'SandboxRestartBusyError';
  return error;
}

/** `restart()`/`stopResident()`/`dispose()` wait at most this long, from the call, for the old Worker to answer;
 * then its program has as long, from the stop's arrival there, to finish the fs calls it began (ADR-0697). */
export const RESTART_LIVENESS_TIMEOUT_MS = 1_000;
/** Total bound on their storage flush, from the call (= vfs report timeout, ADR-0358). */
export const RESTART_FLUSH_TIMEOUT_MS = 30_000;

const crashed = new WeakSet<ToolchainRuntimeController>();
/** From the sandbox's own `exit` (error) listener, which runs before the caller's: `isReady()` is still true there. */
export function markCrashed(target: ToolchainRuntimeController): void {
  crashed.add(target);
}

const accounted = new WeakSet<ToolchainRuntimeController>();
/** A replacement let it go, its loss, if any, already in the sandbox's marker: the next report adds none. */
export function markAccounted(target: ToolchainRuntimeController): void {
  accounted.add(target);
}

/**
 * Before public `restart()`, a stop (`stopResident()`, runBin retirement) or `dispose()` lets the
 * old Worker go (the project replacement does not wait). true = what it holds is on disk, or nothing to
 * wait for, returned synchronously (memory storage; a Worker that never finished its handshake
 * ran no guest code). A gone OPFS Worker (crashed, disposed) = unflushed: nothing vouches for it.
 * First its guest dies in place (ADR-0697): nothing it runs serves or binds after the stop's answer,
 * which is the liveness probe, nor writes past the flush's. Page-side bounds: an unanswered stop = a
 * wedged realm; storage past the total = unflushed. Refused (a resident's launch) or any rejection =
 * unflushed. Beside a project command the stop only answers, nothing dies and this is the flush's own
 * outcome; the report is `true` there by the caller's count of the command (its effects are unknown).
 */
export function flushBeforeRestart(target: ToolchainRuntimeController): boolean | Promise<boolean> {
  if (backend(target) !== 'opfs' || accounted.has(target)) return true;
  if (!target.isReady() || crashed.has(target)) return false;
  return flushOpfs(target.ending);
}

async function flushOpfs(ending: ToolchainRuntimeController['ending']): Promise<boolean> {
  const timers: ReturnType<typeof setTimeout>[] = [];
  const after = (ms: number) =>
    new Promise<false>((resolve) => timers.push(setTimeout(resolve, ms, false)));
  const total = after(RESTART_FLUSH_TIMEOUT_MS);
  try {
    const probe = ending.stopGuest(RESTART_LIVENESS_TIMEOUT_MS).then(
      () => 'answers' as const,
      () => false,
    );
    // Its last answer may be an earlier call's (a restart cut by this disposal): it speaks for this one too.
    const { ended } = ending;
    const alive = await Promise.race([ended, probe, after(RESTART_LIVENESS_TIMEOUT_MS)]);
    if (alive !== 'answers') return alive;
    const flush = ending.flush().then(
      (receipt) => receipt.persistence === 'flushed',
      () => false,
    );
    return await Promise.race([ended, flush, total]);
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
