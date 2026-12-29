import { expect, it, vi } from 'vitest';
import { OpfsDrainScheduler, type PersistOperation } from './opfs-drain-scheduler.ts';

function saves() {
  const batches: string[][] = [];
  const ends: (() => void)[] = [];
  const never = () => {
    throw new Error('no timeout expected');
  };
  const scheduler = new OpfsDrainScheduler(
    { onTimeout: never },
    undefined,
    (operations: readonly PersistOperation[]) => {
      batches.push(operations.map(({ paths }) => paths[0] ?? ''));
      return new Promise<void>((resolve) => ends.push(resolve));
    },
  );
  return {
    scheduler,
    batches,
    write: (path: string) => scheduler.enqueue('write', [path]),
    /** The save that runs now is done. */
    end: async () => {
      ends.shift()?.();
      await turn();
    },
  };
}
const turn = () => new Promise<void>((resolve) => setTimeout(resolve));

it('what is written in pieces under a hold is saved at once, after it', async () => {
  const { scheduler, batches, write } = saves();
  const release = scheduler.hold();
  for (const path of ['/a', '/b', '/c']) {
    write(path);
    await turn();
  }
  expect(batches).toEqual([]);
  release();
  expect(batches).toEqual([['/a', '/b', '/c']]);
});

it('a save that ran when the hold began does not take the held writes with it', async () => {
  const { scheduler, batches, write, end } = saves();
  write('/before');
  await turn();
  const release = scheduler.hold();
  write('/a');
  await end();
  expect(batches).toEqual([['/before']]);
  release();
  expect(batches).toEqual([['/before'], ['/a']]);
});

it('one hold does not end another, however often it is released', async () => {
  const { scheduler, batches, write } = saves();
  const outer = scheduler.hold();
  const inner = scheduler.hold();
  write('/a');
  inner();
  inner();
  await turn();
  expect(batches).toEqual([]);
  outer();
  expect(batches).toEqual([['/a']]);
});

it('a barrier under a hold does not wait for another save to begin its own', async () => {
  const { scheduler, batches, write, end } = saves();
  const release = scheduler.hold();
  write('/a');
  const asked = scheduler.reportingBarrier();
  expect(batches).toEqual([['/a']]);
  await end();
  await asked;
  release();
});

it.each(['reportingBarrier', 'settledBarrier', 'afterMutations'] as const)(
  '%s under a hold saves what it asks for, and answers once that is saved',
  async (barrier) => {
    const { scheduler, batches, write, end } = saves();
    // A save is running: the asked one comes after it.
    write('/before');
    await turn();
    const release = scheduler.hold();
    write('/a');
    let answered = false;
    const asked = scheduler[barrier](() => write('/b')).then(() => {
      answered = true;
    });
    const wanted = barrier === 'afterMutations' ? ['/a', '/b'] : ['/a'];
    await end();
    write('/later');
    expect(batches).toEqual([['/before'], wanted]);
    expect(answered).toBe(false);
    await end();
    await asked;
    expect(batches).toHaveLength(2);
    release();
    expect(batches.at(-1)).toEqual(['/later']);
  },
);

it.each(['reportingBarrier', 'settledBarrier', 'afterMutations'] as const)(
  '%s asked for before a hold, behind a save that runs, does not wait for its end',
  async (barrier) => {
    const { scheduler, batches, write, end } = saves();
    write('/before');
    await turn();
    write('/a');
    const asked = scheduler[barrier](() => write('/b'));
    const release = scheduler.hold();
    write('/later');
    await end();
    expect(batches).toHaveLength(2);
    await end();
    await asked;
    release();
  },
);

it('a hold outlasts the spacing of saves and its caps: what is held is a list of paths', async () => {
  const timers: { at: number; run: () => void }[] = [];
  let now = 0;
  const batches: number[] = [];
  const scheduler = new OpfsDrainScheduler(
    { onTimeout: () => {}, bytesOf: () => 16 * 1024 * 1024 },
    undefined,
    async (operations) => {
      batches.push(operations.length);
    },
    {
      now: () => now,
      setTimeout: (run, ms) => timers.push({ at: now + ms, run }) as never,
      clearTimeout: () => {},
    },
  );
  scheduler.enqueue('write', ['/before']);
  await turn();
  // Its timer is armed: the save before is not 100 ms old.
  scheduler.enqueue('write', ['/a']);
  const release = scheduler.hold();
  for (let n = 0; n < 4096; n += 1) scheduler.enqueue('write', [`/${n}`]);
  now = 1000;
  for (const { at, run } of timers) if (at <= now) run();
  await turn();
  expect(batches).toEqual([1]);
  // No timer turns meanwhile: an endless delay is 1 ms to the real one.
  expect(timers.filter(({ at }) => at === Number.POSITIVE_INFINITY)).toEqual([]);
  release();
  expect(batches).toEqual([1, 4097]);
});

it("a write is saved while a program's fake clock has the global queueMicrotask", async () => {
  const { batches, write } = saves();
  const real = globalThis.queueMicrotask;
  globalThis.queueMicrotask = () => {};
  try {
    write('/a');
  } finally {
    globalThis.queueMicrotask = real;
  }
  await turn();
  expect(batches).toEqual([['/a']]);
});

it("a program's fake clock neither rings the watchdog of a write nor holds it", async () => {
  let onTimeout!: () => void;
  const late = new Promise<void>((resolve) => {
    onTimeout = resolve;
  });
  const started = vi.fn(() => new Promise<void>(() => {}));
  const scheduler = new OpfsDrainScheduler({ onTimeout }, 40);
  const timers = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const armed = vi.fn(() => 0);
  Object.assign(globalThis, { setTimeout: armed, clearTimeout: () => {} });
  try {
    scheduler.enqueue('write', ['/a'], started);
    await new Promise<void>((resolve) => timers.setTimeout(resolve));
  } finally {
    Object.assign(globalThis, timers);
  }
  expect(started).toHaveBeenCalledOnce();
  expect(armed).not.toHaveBeenCalled();
  await late;
});
