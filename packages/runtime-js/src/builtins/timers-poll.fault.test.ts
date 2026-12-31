/** `immediatesFirst` over a browser's tasks: an immediate has a message and a task, and runs once. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

type Realm = {
  io: typeof import('@riftydev/io');
  process: typeof import('./process.ts');
  timers: typeof import('./timers.ts');
};
let realm: Realm;
const host = { setTimeout };
/** What `scheduler.postTask` took; a row runs them in the order it is about. */
let tasks: (() => void)[] = [];
/** How far the clock the timers read is ahead of the machine's. */
let ahead = 0;
/** The clock stands still. */
let stopped: number | undefined;

beforeAll(async () => {
  vi.resetModules();
  vi.stubGlobal('setImmediate', undefined); // As in a browser: the queue is a MessageChannel.
  vi.stubGlobal('scheduler', { postTask: (run: () => void) => void tasks.push(run) });
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => stopped ?? now() + ahead);
  realm = {
    io: await import('@riftydev/io'),
    process: await import('./process.ts'),
    timers: await import('./timers.ts'),
  };
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
beforeEach(() => {
  tasks = [];
});

/** Every message there is, then every task, until neither brings more. */
const settle = async () => {
  for (let quiet = 0; quiet < 3; quiet++) {
    await new Promise((done) => host.setTimeout(done, 5));
    for (; tasks.length > 0; quiet = 0) tasks.shift()?.();
  }
};

it('its task runs it, its message finds nothing', async () => {
  const out: string[] = [];
  realm.timers.setImmediate(() => out.push('a'));
  realm.timers.setImmediate(() => out.push('b'));
  realm.io.pollEnded();
  for (const task of tasks.splice(0)) task();
  expect(out).toEqual(['a', 'b']);
  await settle();
  expect(out).toEqual(['a', 'b']);
});

it('a second event posts no second task', () => {
  const handle = realm.timers.setImmediate(() => {});
  realm.io.pollEnded();
  realm.io.pollEnded();
  expect(tasks).toHaveLength(1);
  realm.timers.clearImmediate(handle);
});

it.each(['its task', 'its message'])(
  'behind a tick that waits it runs once, in its order: %s comes first',
  async (first) => {
    const out: string[] = [];
    await Promise.resolve().then(() => realm.process.riftyProcess.nextTick(() => out.push('tick')));
    const [tick] = tasks.splice(0);
    realm.timers.setImmediate(() => out.push('a'));
    realm.timers.setImmediate(() => out.push('b'));
    realm.io.pollEnded();
    const hurried = tasks.splice(0);
    expect(hurried).toHaveLength(2);
    const byTask = () => {
      for (const task of hurried) task();
    };
    const byMessage = () => new Promise((done) => host.setTimeout(done, 5));
    if (first === 'its task') byTask();
    await byMessage();
    if (first !== 'its task') byTask();
    expect(out).toEqual([]); // All four were put off.
    tick?.();
    await settle();
    expect(out).toEqual(['tick', 'a', 'b']);
  },
);

it('cleared between the event and its task it never runs', async () => {
  const out: string[] = [];
  const handle = realm.timers.setImmediate(() => out.push('cleared'));
  realm.timers.setImmediate(() => out.push('kept'));
  realm.io.pollEnded();
  expect(tasks).toHaveLength(2);
  realm.timers.clearImmediate(handle);
  await settle();
  expect(out).toEqual(['kept']);
});

// Without COI an installed bin that the terminal runs shares its realm: one queue for both.
it("another process's event runs nothing of one that ended", async () => {
  const out: string[] = [];
  let retired = false;
  const child = realm.timers.createTimerScope({
    invoke: (run) => run(),
    wake: () => {},
    retired: () => retired,
  });
  child.setImmediate(() => out.push('ended'));
  realm.timers.setImmediate(() => out.push('running'));
  realm.io.pollEnded();
  expect(tasks).toHaveLength(2);
  retired = true;
  child.retire();
  child.setImmediate(() => out.push('after its end'));
  await settle();
  expect(out).toEqual(['running']);
});

// Node: the timers due when the phase began, then the immediates, then a timer that came due meanwhile.
it("a timer's own event: the rest of its phase runs first, once, whenever the host brings it", async () => {
  const out: string[] = [];
  const { setTimeout, setImmediate, clearTimeout } = realm.timers;
  const { nextTick } = realm.process.riftyProcess;
  stopped = performance.now(); // All armed in one ms: their order is of their delays.
  const first = new Promise<void>((done) => {
    setTimeout(() => {
      out.push('T1');
      setTimeout(() => out.push('of T1'), 9);
      ahead += 20; // That one is due while the phase runs.
      setImmediate(() => out.push('immediate of T1'));
      realm.io.pollEnded();
      Promise.resolve().then(() => nextTick(() => out.push("tick of T1's job")));
      done();
    }, 1);
  });
  // 3 ms apart: two of one ms run in the order they were armed.
  setTimeout(() => out.push('T3'), 12.9);
  setTimeout(() => out.push('T4'), 12.1); // A delay counts in whole ms.
  const moved = setTimeout(() => out.push('moved'), 9);
  const cleared = setTimeout(() => out.push('cleared'), 9);
  setTimeout(() => {
    setImmediate(() => out.push('immediate of T2'));
    const before = tasks.length;
    realm.io.pollEnded();
    out.push(`T2, ${tasks.length - before} tasks more`);
    clearTimeout(cleared);
    moved.refresh();
  }, 6);
  stopped = undefined;
  ahead += 16; // All are due when T1 runs; the host has the rest for later.
  await first.then(() => {}); // Behind the job.
  while (tasks.length > 0) tasks.shift()?.(); // Still T1's turn of the host: no message came.
  const phase = [
    'T1',
    "tick of T1's job",
    'T2, 0 tasks more',
    'T3',
    'T4',
    'immediate of T1',
    'immediate of T2',
  ];
  expect(out).toEqual(phase);
  await vi.waitUntil(() => out.includes('of T1') && out.includes('moved'));
  await settle();
  expect(out.slice(phase.length).sort()).toEqual(['moved', 'of T1']);
});

// Chromium brings a long timer some ms late, behind events of the next poll phase.
it('a timer that comes late out of its phase brings no later one into it', async () => {
  const out: string[] = [];
  const { setTimeout, setImmediate } = realm.timers;
  setTimeout(() => {
    setTimeout(() => out.push('T3'), 9);
    ahead += 20; // T3 is due when the late one runs.
  }, 1);
  const late = new Promise<void>((done) => {
    setTimeout(() => {
      setImmediate(() => out.push('immediate'));
      realm.io.pollEnded();
      done();
    }, 5);
  });
  ahead += 8; // Both are due when the first runs.
  await late;
  while (tasks.length > 0) tasks.shift()?.();
  expect(out).toEqual(['immediate']);
  await vi.waitUntil(() => out.includes('T3'));
});

it('a timer of the phase that the host brings first runs once', async () => {
  const out: string[] = [];
  realm.timers.setTimeout(() => {
    realm.io.pollEnded();
    out.push(`${tasks.length} task`);
  }, 1);
  realm.timers.setTimeout(() => out.push('T2'), 5);
  ahead += 8; // Both are due when the first runs.
  await vi.waitUntil(() => out.includes('T2'));
  await settle();
  expect(out).toEqual(['1 task', 'T2']);
});

it('a due timer put off behind a tick runs once, though its phase was ended meanwhile', async () => {
  const out: string[] = [];
  const { setTimeout } = realm.timers;
  const first = new Promise<void>((done) => {
    setTimeout(() => {
      realm.io.pollEnded();
      out.push(`${tasks.length} task`);
      Promise.resolve().then(() => realm.process.riftyProcess.nextTick(() => out.push('tick')));
      done();
    }, 1);
  });
  setTimeout(() => out.push('T2'), 5);
  ahead += 8; // Both are due when the first runs.
  await first.then(() => {}); // Behind the job.
  tasks.shift()?.(); // The end of the phase waits for the tick,
  await new Promise((done) => host.setTimeout(done, 10)); // and so does T2, which the host brings.
  await settle();
  expect(out).toEqual(['1 task', 'tick', 'T2']);
});

it('delays of 0 and 1 are one ms: of one phase, but for a timer armed while it runs', async () => {
  const out: string[] = [];
  const { setTimeout, setImmediate } = realm.timers;
  stopped = performance.now(); // Chromium runs a delay of 0 within the ms.
  const first = new Promise<void>((done) => {
    setTimeout(() => {
      out.push('T1');
      setImmediate(() => out.push('immediate'));
      setTimeout(() => out.push('of T1'), 0);
      realm.io.pollEnded();
      done();
    }, 0);
  });
  setTimeout(() => out.push('T2'), 0);
  setTimeout(() => out.push('T3'), 1);
  await first;
  while (tasks.length > 0) tasks.shift()?.();
  stopped = undefined;
  expect(out).toEqual(['T1', 'T2', 'T3', 'immediate']);
  await vi.waitUntil(() => out.includes('of T1'));
});

it("a program's own `sort` and `max` change no order", async () => {
  const out: string[] = [];
  const { setTimeout } = realm.timers;
  const { sort } = Array.prototype;
  stopped = performance.now(); // All armed in one ms: their order is of their delays.
  const first = new Promise<void>((done) => {
    setTimeout(() => {
      out.push('T1');
      realm.io.pollEnded();
      done();
    }, 1);
  });
  setTimeout(() => out.push('T3'), 5);
  setTimeout(() => out.push('T2'), 3);
  stopped = undefined;
  ahead += 8; // All are due when T1 runs.
  vi.spyOn(Math, 'max').mockReturnValue(0);
  vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: unknown[], by) {
    return sort.call(this, by).reverse();
  });
  await first;
  while (tasks.length > 0) tasks.shift()?.();
  vi.mocked(Math.max).mockRestore();
  vi.mocked(Array.prototype.sort).mockRestore();
  expect(out).toEqual(['T1', 'T2', 'T3']);
});

// Node has no timer there: a turn's event is one of the poll phase.
it("a loop turn of rifty's due beside the program's timers is of no phase", async () => {
  const out: string[] = [];
  const { setTimeout, setImmediate } = realm.timers;
  const program = new Promise<void>((done) => {
    setTimeout(() => {
      out.push('T1');
      setImmediate(() => out.push('immediate'));
      realm.io.pollEnded();
      done();
    }, 1);
  });
  const turn = () => out.push('turn');
  realm.io.loopTurns.add(turn);
  setTimeout(turn, 2);
  setTimeout(() => out.push('T2'), 3);
  ahead += 5; // All three are due when T1 runs.
  await program;
  while (tasks.length > 0) tasks.shift()?.();
  expect(out).toEqual(['T1', 'T2', 'immediate']); // The turn is left to the host.
  await vi.waitUntil(() => out.includes('turn'));

  out.length = 0;
  const event = new Promise<void>((done) => {
    const first = () => {
      out.push('turn');
      setImmediate(() => out.push('immediate'));
      realm.io.pollEnded();
      done();
    };
    realm.io.loopTurns.add(first);
    setTimeout(first, 1);
  });
  setTimeout(() => out.push('T'), 2);
  ahead += 5; // T is due too, and its phase has not begun.
  await event;
  while (tasks.length > 0) tasks.shift()?.();
  await vi.waitUntil(() => out.includes('T'));
  expect(out).toEqual(['turn', 'immediate', 'T']);
});

it('an error in a hurried immediate or timer is told as uncaught, and what is behind it runs', async () => {
  const out: string[] = [];
  const { setTimeout, setImmediate } = realm.timers;
  vi.stubGlobal('reportError', (error: Error) => out.push(`uncaught ${error.message}`));
  const first = new Promise<void>((done) => {
    setTimeout(() => {
      setImmediate(() => {
        throw new Error('of an immediate');
      });
      setImmediate(() => out.push('immediate'));
      realm.io.pollEnded();
      done();
    }, 1);
  });
  setTimeout(() => {
    moved.refresh(); // Not of this phase any more.
    throw new Error('of a timer');
  }, 3);
  const moved = setTimeout(() => out.push('moved'), 5);
  setTimeout(() => out.push('T3'), 5);
  ahead += 8; // All are due when the first runs.
  await first;
  while (tasks.length > 0) tasks.shift()?.();
  expect(out).toEqual(['uncaught of a timer', 'T3', 'uncaught of an immediate', 'immediate']);
  await vi.waitUntil(() => out.includes('moved'));
});
