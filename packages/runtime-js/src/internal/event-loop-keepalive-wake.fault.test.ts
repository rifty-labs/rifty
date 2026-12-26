import { createHook } from 'node:async_hooks';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { setActiveNodeProcessBootstrap } from '../builtins/process-bootstrap-identity.ts';
import { NodeProcess, resetNodeProcessExit } from '../builtins/process.ts';
import { clearTimeout as cancel, setTimeout as timeout } from '../builtins/timers.ts';
import {
  awaitDrain,
  awaitProgramDrain,
  drainProgramEntry,
  holdForHop,
  readByLoop,
  recordRejection,
  ref,
  registerNodeEvalDrainLifecycle,
  releaseNodeEvalDrainOwnership,
  resetKeepalive,
  unref,
} from './event-loop-keepalive.ts';

// The browser marker is absent in Node. Use Node's real timers and async_hooks to
// observe what the Worker drain schedules between host tasks.
vi.hoisted(() => vi.stubGlobal('WorkerGlobalScope', class {}));
afterAll(() => vi.unstubAllGlobals());

const task = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  setActiveNodeProcessBootstrap(null);
  resetKeepalive();
});

it.each([
  ['program entry', () => drainProgramEntry(Promise.resolve(), { hasRef: () => false })],
  ['foreground', () => awaitProgramDrain(() => false)],
  ['without options', () => awaitDrain()],
] as const)('%s starts no more timers while a runtime handle holds the loop', async (_, start) => {
  const timer = timeout(() => {}, 60_000);
  // Observe the real host scheduler. Count only the drain's first timer and its descendants.
  const checks = new Set<number>();
  let starting = true;
  const hook = createHook({
    init(id, type, trigger) {
      if (type === 'Timeout' && (starting || checks.has(trigger))) checks.add(id);
    },
  }).enable();
  const drain = start();
  starting = false;
  try {
    await task();
    expect(checks.size).toBe(1);
  } finally {
    hook.disable();
    cancel(timer);
    await drain;
  }
});

it.each(['private', 'caller-owned'])(
  '%s options: both drains resample after ref churn, then wait for the hop and caller',
  async (owner) => {
    ref();
    let listening = true;
    const seen: string[] = [];
    const hasRef = () => listening;
    const opts = { capMs: Number.POSITIVE_INFINITY, followed: true } as const;
    const outer = (owner === 'private' ? awaitProgramDrain(hasRef) : awaitDrain({ hasRef })).then(
      () => seen.push('outer'),
    );
    const inner = (
      owner === 'private' ? drainProgramEntry(Promise.resolve(), opts) : awaitDrain(opts)
    ).then(() => seen.push('inner'));
    await task();
    unref();
    readByLoop(() => seen.push('signal'));
    ref();
    await task();
    await task();
    expect(seen).toEqual(['signal']);
    const hopped = holdForHop();
    unref();
    await task();
    await task();
    expect(seen).toEqual(['signal']);
    hopped();
    await inner;
    expect(seen).toEqual(['signal', 'inner']);
    listening = false;
    await outer;
    expect(seen).toEqual(['signal', 'inner', 'outer']);
  },
);

it('a rejection wakes a held drain and also wins behind its first idle sample', async () => {
  for (const idle of [false, true]) {
    ref();
    const drain = awaitDrain();
    await task();
    if (idle) {
      unref();
      await task();
    }
    const error = new Error('late');
    recordRejection(error);
    await expect(drain).rejects.toBe(error);
    resetKeepalive();
  }
});

it('a caught process.exit still ends a held drain with the first terminal', async () => {
  const process = new NodeProcess();
  setActiveNodeProcessBootstrap(process);
  ref();
  const drain = awaitDrain();
  await task();
  expect(() => process.exit(7)).toThrow();
  await expect(drain).rejects.toMatchObject({ code: 'RIFTY_PROCESS_EXIT', exitCode: 7 });
});

it('replacement and release retire held eval drains without flushing', async () => {
  let prints = 0;
  registerNodeEvalDrainLifecycle({
    beforeExit() {
      prints++;
    },
    projectUnhandled: (reason) => reason,
    terminateUnhandled: (reason) => reason,
  });
  ref();
  const first = awaitDrain();
  await task();
  const second = awaitDrain();
  await task();
  await first;
  releaseNodeEvalDrainOwnership();
  await second;
  expect(prints).toBe(0);
});

it('samples caller release even with a runtime ref', async () => {
  ref();
  let released = false;
  const drain = awaitDrain({ released: () => released });
  await task();
  released = true;
  await drain;
});

it('an eval error wakes a held drain and flushes once before projection', async () => {
  const order: string[] = [];
  registerNodeEvalDrainLifecycle({
    beforeExit() {
      order.push('flush');
    },
    projectUnhandled(reason) {
      order.push('project');
      return reason;
    },
    terminateUnhandled: (reason) => reason,
  });
  ref();
  const drain = awaitDrain();
  await task();
  const error = new Error('eval');
  recordRejection(error);
  await expect(drain).rejects.toBe(error);
  expect(order).toEqual(['flush', 'project']);
});

it('a finite cap still runs when a handle never releases', async () => {
  ref();
  let now = 0;
  const drain = awaitDrain({ capMs: 10, now: () => now });
  await task();
  now = 11;
  await expect(drain).rejects.toThrow('drain cap (10ms)');
});

it.each(['at launch', 'before the first check', 'by proxy'])(
  'samples a release probe supplied %s only on host tasks',
  async (when) => {
    ref();
    let released = false;
    let reads = 0;
    function probe(this: unknown) {
      return released && this === options;
    }
    const options =
      when === 'by proxy'
        ? new Proxy(
            {},
            {
              get(target, key, receiver) {
                if (key !== 'released') return Reflect.get(target, key, receiver);
                reads++;
                return probe;
              },
            },
          )
        : {};
    const install = () =>
      Object.defineProperty(options, 'released', {
        get() {
          reads++;
          return released ? probe : undefined;
        },
      });
    if (when === 'at launch') install();
    let settled = false;
    const drain = awaitDrain(options).then(() => {
      settled = true;
    });
    if (when === 'before the first check') install();
    const atLaunch = reads;
    await task();
    released = true;
    await task();
    const whileHeld = settled;
    unref();
    await drain;
    expect({ atLaunch, whileHeld }).toEqual({ atLaunch: 0, whileHeld: true });
  },
);

it.each([1, 2])(
  'reset wakes the loop with %i drain(s) and leaves no abandoned signal reader',
  async (count) => {
    ref();
    const events: string[] = [];
    const ids = ['first', 'second'].slice(0, count);
    for (const id of ids) {
      void drainProgramEntry(Promise.resolve(), { followed: true }).then(() => events.push(id));
    }
    await task();
    resetKeepalive();
    await task();
    await task();
    readByLoop(() => events.push('delivered'));
    expect(events).toEqual([...ids, 'delivered']);
  },
);

it('a lease released while inspecting a stale exit signal cannot park afterwards', async () => {
  const process = new NodeProcess();
  setActiveNodeProcessBootstrap(process);
  try {
    process.exit(1);
  } catch (signal) {
    recordRejection(signal);
    // A signal that reached guest code can run a getter during the stale check.
    Object.defineProperty(signal, 'code', {
      get() {
        releaseNodeEvalDrainOwnership();
        return 'RIFTY_PROCESS_EXIT';
      },
    });
  }
  resetNodeProcessExit(process);
  registerNodeEvalDrainLifecycle({
    beforeExit() {
      throw new Error('orphan flushed');
    },
    projectUnhandled: (reason) => reason,
    terminateUnhandled: (reason) => reason,
  });
  ref();
  let settled = false;
  const drain = awaitDrain().then(() => {
    settled = true;
  });
  await task();
  await task();
  const whileHeld = settled;
  unref();
  await drain;
  expect(whileHeld).toBe(true);
});

it('honors a release added after the first held check, before a competing rejection', async () => {
  ref();
  const options: { released?: () => boolean } = {};
  const caller = awaitDrain(options);
  const other = awaitDrain();
  await task();
  options.released = () => true;
  let released = false;
  void caller.then(() => {
    released = true;
  });
  await task();
  const whileHeld = released;
  const error = new Error('other drain');
  recordRejection(error);
  await expect(other).rejects.toBe(error);
  await caller;
  expect(whileHeld).toBe(true);
});

it('a caller can supply a release method through a proxy after the first check', async () => {
  ref();
  let probe = false;
  const lookedUp: PropertyKey[] = [];
  const options = new Proxy(
    {},
    {
      get(target, key, receiver) {
        if (key === 'released' && probe) return () => true;
        return Reflect.get(target, key, receiver);
      },
      has(target, key) {
        lookedUp.push(key);
        return Reflect.has(target, key);
      },
    },
  );
  let released = false;
  const drain = awaitDrain(options).then(() => {
    released = true;
  });
  await task();
  probe = true;
  await task();
  const whileHeld = released;
  unref();
  await drain;
  expect({ whileHeld, lookedUp }).toEqual({ whileHeld: true, lookedUp: [] });
});

it('the program entry options remain live once hasRef has received the copy', async () => {
  let receiver!: { released?: () => boolean };
  let released = false;
  const drain = drainProgramEntry(Promise.resolve(), {
    hasRef() {
      receiver = this;
      return true;
    },
  }).then(() => {
    released = true;
  });
  await task();
  ref();
  await task();
  receiver.released = () => true;
  await task();
  const whileHeld = released;
  unref();
  await drain;
  expect(whileHeld).toBe(true);
});

it('a signal in a transient idle gap does not reorder foreground drains', async () => {
  ref();
  const seen: string[] = [];
  const start = (id: string) => awaitProgramDrain(() => false).then(() => seen.push(id));
  const a = start('a');
  await task(); // Already asleep when the second drain starts.
  const b = start('b');
  await task();
  unref();
  readByLoop(() => seen.push('signal'));
  ref();
  await task();
  await task();
  unref();
  await Promise.all([a, b]);
  expect(seen).toEqual(['signal', 'a', 'b']);
});
