/**
 * ADR-0548: the owner's end outlives the Workers it just ended by OWNER_END_AFTER_WORKER_MS. The clock
 * is supplied (an OS reading); the moment a Worker ended is the kernel's real note.
 */
import { realmRecord } from '@riftydev/io';
import {
  KERNEL_LAST_WORKER_END_KEY,
  lastWorkerEnd,
  noteWorkerEnd,
} from '@riftydev/kernel/internal';
import { afterEach, expect, it } from 'vitest';
import { OWNER_END_AFTER_WORKER_MS, type OwnerEndClock, endWorkbenchOwner } from './owner-end.ts';

afterEach(() => {
  Reflect.deleteProperty(realmRecord, KERNEL_LAST_WORKER_END_KEY);
});

/** A clock at `now`; each wait is recorded and resolves when the test releases it, its time passed. */
function manualClock(start: number) {
  let now = start;
  const waits: { ms: number; release: (at?: number) => void }[] = [];
  const clock: OwnerEndClock = {
    now: () => now,
    wait: (ms) =>
      new Promise<void>((resolve) =>
        waits.push({
          ms,
          release(at = now + ms) {
            now = at;
            resolve();
          },
        }),
      ),
  };
  return { clock, waits };
}

/** Each wait's length, to 1 µs: `last + 250 - now` carries the stamp's float error. */
const waitedMs = (waits: readonly { ms: number }[]) =>
  waits.map(({ ms }) => Math.round(ms * 1_000) / 1_000);

/** Records whether `promise` settled, and how. */
function track(promise: Promise<unknown>) {
  const state: { settled: boolean; error?: unknown } = { settled: false };
  promise.then(
    () => {
      state.settled = true;
    },
    (error: unknown) => {
      state.settled = true;
      state.error = error;
    },
  );
  return state;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const noShutdown = () => Promise.reject(new Error('shutdown asked'));

it('is 250 ms', () => {
  expect(OWNER_END_AFTER_WORKER_MS).toBe(250);
});

it('with no Worker ended, ends with its lifetime, no wait', async () => {
  const { clock, waits } = manualClock(1_000);
  await endWorkbenchOwner(Promise.resolve(), noShutdown, clock);
  expect(waits).toEqual([]);
});

it('does not end before OWNER_END_AFTER_WORKER_MS after the last Worker it ended', async () => {
  noteWorkerEnd();
  const { clock, waits } = manualClock((lastWorkerEnd() as number) + 100);
  const end = track(endWorkbenchOwner(Promise.resolve(), noShutdown, clock));
  await flush();
  expect(end.settled).toBe(false);
  expect(waitedMs(waits)).toEqual([OWNER_END_AFTER_WORKER_MS - 100]);
  waits[0]?.release();
  await flush();
  expect(end).toEqual({ settled: true });
});

it('a Worker ended during the wait moves the end: OWNER_END_AFTER_WORKER_MS after that one', async () => {
  noteWorkerEnd();
  const { clock, waits } = manualClock((lastWorkerEnd() as number) + 100);
  const end = track(endWorkbenchOwner(Promise.resolve(), noShutdown, clock));
  await flush();
  expect(waitedMs(waits)).toEqual([OWNER_END_AFTER_WORKER_MS - 100]);
  // A delayed kill lands while it waits; the wait ends 10 ms after it.
  noteWorkerEnd();
  waits[0]?.release((lastWorkerEnd() as number) + 10);
  await flush();
  expect(end.settled).toBe(false);
  expect(waitedMs(waits)).toEqual([
    OWNER_END_AFTER_WORKER_MS - 100,
    OWNER_END_AFTER_WORKER_MS - 10,
  ]);
  waits[1]?.release();
  await flush();
  expect(end).toEqual({ settled: true });
});

it('on the host clock: idle, ends no sooner than OWNER_END_AFTER_WORKER_MS after the last Worker end', async () => {
  // Before the note: the end it waits from is no earlier.
  const before = performance.now();
  noteWorkerEnd();
  // Idle, not busy: a task (as a termination notice) queued meanwhile runs before the end.
  let taken = false;
  setTimeout(() => {
    taken = true;
  }, 0);
  await endWorkbenchOwner(Promise.resolve(), noShutdown);
  expect(performance.now() - before).toBeGreaterThanOrEqual(OWNER_END_AFTER_WORKER_MS);
  expect(taken).toBe(true);
});

it('on the host clock: a Worker ended during the wait moves the end', async () => {
  noteWorkerEnd();
  // A delayed kill lands 100 ms into the wait; the end is OWNER_END_AFTER_WORKER_MS after it.
  let before = Number.NaN;
  setTimeout(() => {
    before = performance.now();
    noteWorkerEnd();
  }, 100);
  await endWorkbenchOwner(Promise.resolve(), noShutdown);
  expect(performance.now() - before).toBeGreaterThanOrEqual(OWNER_END_AFTER_WORKER_MS);
});

it('a Worker ended OWNER_END_AFTER_WORKER_MS ago or more: no wait', async () => {
  noteWorkerEnd();
  const { clock, waits } = manualClock((lastWorkerEnd() as number) + OWNER_END_AFTER_WORKER_MS);
  await endWorkbenchOwner(Promise.resolve(), noShutdown, clock);
  expect(waits).toEqual([]);
});

it('a failed end (its flush failed) shuts down, waits as well, then fails with its error', async () => {
  const failure = new Error('flush failed');
  let shutdowns = 0;
  const shutdown = async () => {
    shutdowns += 1;
    noteWorkerEnd();
  };
  const { clock, waits } = manualClock(performance.now());
  const end = track(endWorkbenchOwner(Promise.reject(failure), shutdown, clock));
  await flush();
  expect(shutdowns).toBe(1);
  expect(end.settled).toBe(false);
  expect(waits).toHaveLength(1);
  waits[0]?.release();
  await flush();
  expect(end).toEqual({ settled: true, error: failure });
});

it('a failed end whose shutdown fails too: both, after the wait', async () => {
  const failure = new Error('flush failed');
  const cleanup = new Error('shutdown failed');
  const shutdown = async () => {
    noteWorkerEnd();
    throw cleanup;
  };
  const { clock, waits } = manualClock(performance.now());
  const end = track(endWorkbenchOwner(Promise.reject(failure), shutdown, clock));
  await flush();
  expect(end.settled).toBe(false);
  waits[0]?.release();
  await flush();
  expect(end.error).toBeInstanceOf(AggregateError);
  expect((end.error as AggregateError).errors).toEqual([failure, cleanup]);
});
