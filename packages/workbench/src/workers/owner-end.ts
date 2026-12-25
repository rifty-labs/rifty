import { lastWorkerEnd } from '@riftydev/kernel/internal';

/**
 * How long the owner outlives a Worker it ended (ADR-0548). The slowest end after `terminate()` seen
 * with an idle owner: 57 ms (Chromium 148, loaded host).
 */
export const OWNER_END_AFTER_WORKER_MS = 250;

/** The clock the owner reads; a test supplies it. */
export interface OwnerEndClock {
  now(): number;
  wait(ms: number): Promise<void>;
}

const hostClock: OwnerEndClock = {
  now: () => performance.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * The owner's end: its lifetime, or on a failure its shutdown, which runs anyway. It settles not
 * before {@link OWNER_END_AFTER_WORKER_MS} after this realm last ended a Worker. A termination
 * notice still queued when its creator ends is dropped, and Chromium keeps the creator's thread
 * until reload (ADR-0548); idle, the owner takes it in.
 */
export async function endWorkbenchOwner(
  lifetime: Promise<unknown>,
  shutdown: () => Promise<void>,
  clock: OwnerEndClock = hostClock,
): Promise<void> {
  try {
    await lifetime;
  } catch (error) {
    const failures = [error];
    try {
      await shutdown();
    } catch (cleanup) {
      if (!failures.includes(cleanup)) failures.push(cleanup);
    }
    if (failures.length === 1) throw error;
    throw new AggregateError(failures, 'Workbench owner failed and cleanup also failed');
  } finally {
    // Read again after each wait: a Worker ended during one (a delayed kill) moves the end.
    for (;;) {
      const last = lastWorkerEnd();
      const left = last === undefined ? 0 : last + OWNER_END_AFTER_WORKER_MS - clock.now();
      if (left <= 0) break;
      await clock.wait(left);
    }
  }
}
