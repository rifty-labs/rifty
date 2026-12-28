import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// The clock is supplied, `postTask` is this list: a task runs when a row says the jobs are done.
let time = 0;
const tasks: Array<() => void> = [];
const jobsEnd = () => {
  for (const run of tasks.splice(0)) run();
};
const clockOfHost = performance.now.bind(performance);
const clock = vi.fn(() => time);
let turn: typeof import('./turn.ts');
let cpu: typeof import('./cpu-time.ts');

beforeAll(async () => {
  vi.stubGlobal('scheduler', { postTask: (run: () => void) => tasks.push(run) });
  vi.spyOn(performance, 'now').mockImplementation(clock);
  vi.resetModules();
  turn = await import('./turn.ts');
  cpu = await import('./cpu-time.ts');
  turn.installTickQueue({
    waiting: () => ticks.length > 0,
    drain() {
      for (const run of ticks.splice(0)) run();
    },
    push() {},
    hold: () => () => {},
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
beforeEach(() => {
  jobsEnd();
  cpu.resetCpuTime();
});

const ticks: Array<() => void> = [];
const work = (ms: number) => {
  time += ms;
};

it('a program that never asks pays one task, and no clock reading a turn', () => {
  turn.startCpuTime();
  expect(tasks).toHaveLength(1);
  jobsEnd();
  clock.mockClear();
  for (let i = 0; i < 100; i++) turn.runTurn(() => cpu.cpuWaits(true, () => {}));
  expect(clock).not.toHaveBeenCalled();
  expect(tasks).toEqual([]);
});

it('the first reading has the main script and its promise jobs, not the idle time after them', () => {
  turn.startCpuTime();
  turn.runTurn(() => work(200));
  work(30); // promise jobs
  jobsEnd();
  work(5000); // a slow `fetch`: its promise opens no turn
  expect(turn.cpuTime()).toEqual({ user: 230, system: 0 });
});

it('after a reading each turn counts to the end of its promise jobs', () => {
  turn.cpuTime();
  jobsEnd();
  work(1000);
  turn.runTurn(() => work(5));
  work(2);
  jobsEnd();
  work(1000);
  turn.cpuResumes(); // a promise of the browser's
  work(3);
  jobsEnd();
  work(1000);
  expect(turn.cpuTime()).toEqual({ user: 10, system: 0 });
});

it('a tick a promise job queues counts, in the task it runs in', () => {
  turn.cpuTime();
  ticks.push(() => work(20));
  turn.tickQueued(); // outside a turn: behind the open stretch's mark
  jobsEnd();
  expect(ticks).toEqual([]);
  work(3); // its promise jobs
  jobsEnd();
  work(1000);
  expect(turn.cpuTime()).toEqual({ user: 23, system: 0 });
});

it('a blocked wait is in one field or none, never in `user`', () => {
  turn.cpuTime();
  work(1);
  cpu.cpuWaits(true, () => work(20));
  work(1);
  cpu.cpuWaits(false, () => work(300));
  work(1);
  expect(() =>
    cpu.cpuWaits(true, () => {
      work(4);
      throw new Error('timed out');
    }),
  ).toThrow('timed out');
  expect(turn.cpuTime()).toEqual({ user: 3, system: 24 });
});

it('a sleep of this thread is no work', async () => {
  const { sleepSync } = await import('../sleep-sync.ts');
  clock.mockImplementation(clockOfHost);
  try {
    const before = turn.cpuTime()!;
    sleepSync(200);
    const after = turn.cpuTime()!;
    // physical: observed 0.1 ms of a 200 ms sleep
    expect(after.user - before.user).toBeLessThanOrEqual(100);
  } finally {
    clock.mockImplementation(() => time);
  }
});

it('a reading is never below the one before it', () => {
  time = 0.1 + 0.2;
  let last = turn.cpuTime()!;
  for (let i = 0; i < 1000; i++) {
    cpu.cpuWaits(i % 2 === 0, () => work(1 / 3));
    if (i % 7 === 0) work(0.1);
    const next = turn.cpuTime()!;
    expect(next.user).toBeGreaterThanOrEqual(last.user);
    expect(next.system).toBeGreaterThanOrEqual(last.system);
    last = next;
  }
});

it('a program that never asks pays nothing for one before it that did', () => {
  turn.cpuTime();
  jobsEnd();
  cpu.resetCpuTime();
  turn.runTurn(() => work(5));
  expect(tasks).toEqual([]);
});

it('a process starts at zero, whatever stretch of the one before it is still open', () => {
  turn.startCpuTime();
  work(50);
  turn.cpuTime();
  cpu.resetCpuTime();
  turn.startCpuTime();
  work(7);
  tasks.shift()!(); // the earlier process'
  work(2);
  expect(turn.cpuTime()).toEqual({ user: 9, system: 0 });
});

it("the loop's time starts after the main script and splits into work and the wait between", () => {
  turn.startCpuTime();
  turn.runTurn(() => {
    work(200);
    expect(turn.loopTime()).toBeUndefined();
  });
  jobsEnd();
  work(70);
  turn.runTurn(() => {
    expect(turn.loopTime()).toEqual({ idle: 70, active: 0 });
    work(30);
    expect(turn.loopTime()).toEqual({ idle: 70, active: 30 });
  });
  jobsEnd();
  work(400);
  turn.runTurn(() => expect(turn.loopTime()).toEqual({ idle: 470, active: 30 }));
});
