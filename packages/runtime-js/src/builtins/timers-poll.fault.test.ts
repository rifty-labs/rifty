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

beforeAll(async () => {
  vi.resetModules();
  vi.stubGlobal('setImmediate', undefined); // As in a browser: the queue is a MessageChannel.
  vi.stubGlobal('scheduler', { postTask: (run: () => void) => void tasks.push(run) });
  realm = {
    io: await import('@riftydev/io'),
    process: await import('./process.ts'),
    timers: await import('./timers.ts'),
  };
});
afterAll(() => vi.unstubAllGlobals());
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
  realm.timers.clearImmediate(handle);
  await settle();
  expect(out).toEqual(['kept']);
});

// Without COI an installed bin runs in its parent's realm: one queue, and one's event hurries the other's.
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
  retired = true;
  child.retire();
  child.setImmediate(() => out.push('after its end'));
  await settle();
  expect(out).toEqual(['running']);
});

// Node ends its timers phase first, then runs the immediates; the event was one of a timer's own.
it('while timers of the phase are left the tasks wait for them, and no longer', async () => {
  const out: string[] = [];
  const count = () => out.push(`${tasks.length} tasks`);
  realm.timers.setTimeout(() => {
    out.push('T1');
    realm.timers.setImmediate(() => out.push('immediate'));
    realm.io.pollEnded();
    Promise.resolve().then(count);
  }, 1);
  realm.timers.setTimeout(() => {
    out.push('T2');
    Promise.resolve().then(count); // T2's turn is over.
  }, 2);
  for (const until = performance.now() + 8; performance.now() < until; );
  await settle();
  expect(out).toEqual(['T1', '0 tasks', 'T2', '1 tasks', 'immediate']);
});
