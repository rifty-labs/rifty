/**
 * ADR-0548: the owner's end outlives the Workers it just ended by OWNER_END_AFTER_WORKER_MS. The clock
 * is supplied (an OS reading); the moment a Worker ended is the kernel's real note.
 */
import {
  KERNEL_LAST_WORKER_END_KEY,
  lastWorkerEnd,
  noteWorkerEnd,
} from '@riftydev/kernel/internal';
import { afterEach, expect, it } from 'vitest';
import { OWNER_END_AFTER_WORKER_MS, type OwnerEndClock, endWorkbenchOwner } from './owner-end.ts';

afterEach(() => {
  Reflect.deleteProperty(globalThis, KERNEL_LAST_WORKER_END_KEY);
});

/** A clock at `now`; each wait is recorded and resolves only when the test releases it. */
function manualClock(now: number) {
  const waits: { ms: number; release: () => void }[] = [];
  const clock: OwnerEndClock = {
    now: () => now,
    wait: (ms) => new Promise<void>((release) => waits.push({ ms, release })),
  };
  return { clock, waits };
}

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
  expect(waits.map(({ ms }) => ms)).toEqual([OWNER_END_AFTER_WORKER_MS - 100]);
  waits[0]?.release();
  await flush();
  expect(end).toEqual({ settled: true });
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
