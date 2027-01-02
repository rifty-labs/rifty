import { afterEach, describe, expect, it } from 'vitest';
import { hold } from '../builtins/host-async-hold.ts';
import { type DrainWakeState, createDrainController, trackPlatformTaskIn } from './drained-loop.ts';
import {
  awaitDrain,
  drainProgramEntry,
  holdForHop,
  readByLoop,
  recordRejection,
  ref,
  resetKeepalive,
  trackPlatformTask,
  unref,
} from './event-loop-keepalive.ts';

afterEach(() => {
  resetKeepalive();
});

/** Yield one real host timer turn so a newly opened drain runs its first tick and parks. */
const hostTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('event-driven DrainController parking and adaptive platform-task pump', () => {
  it('parks with zero timers while held and wakes on demand', () => {
    const state: DrainWakeState = {};
    const timeouts: Array<{ id: number; delay: number; cb: () => void; cleared: boolean }> = [];
    const immediates: Array<{ id: number; cb: () => void; cleared: boolean }> = [];
    let nextId = 1;
    let ticks = 0;

    const ctrl = createDrainController(
      state,
      true,
      {
        setTimeout: ((cb: () => void, delay?: number) => {
          const entry = { id: nextId++, delay: delay ?? 0, cb, cleared: false };
          timeouts.push(entry);
          return entry.id as unknown as ReturnType<typeof globalThis.setTimeout>;
        }) as typeof globalThis.setTimeout,
        clearTimeout: ((id: unknown) => {
          const found = timeouts.find((t) => t.id === id);
          if (found) found.cleared = true;
        }) as typeof globalThis.clearTimeout,
        setImmediate: (cb: () => void) => {
          const entry = { id: nextId++, cb, cleared: false };
          immediates.push(entry);
          return entry.id;
        },
        clearImmediate: (id: unknown) => {
          const found = immediates.find((t) => t.id === id);
          if (found) found.cleared = true;
        },
      },
      undefined,
      () => {
        ticks += 1;
        ctrl.park();
      },
      () => {},
    );

    ctrl.scheduleTick();
    expect(immediates).toHaveLength(1);
    expect(timeouts).toHaveLength(0);

    // First tick parks cleanly with zero armed timers.
    immediates[0]!.cb();
    expect(ticks).toBe(1);
    expect(timeouts).toHaveLength(0);
    expect(immediates).toHaveLength(1);
    expect(ctrl.isScheduled()).toBe(false);
    expect(ctrl.isCapArmed()).toBe(false);

    // Explicit wake schedules an immediate tick (still zero setTimeout calls).
    ctrl.wake();
    expect(immediates).toHaveLength(2);
    expect(timeouts).toHaveLength(0);

    ctrl.cleanup();
    expect(immediates[1]!.cleared).toBe(true);
    expect(state.drains?.size).toBe(0);
  });

  it('backs off adaptive platform-task pump 1→2→4→8→16ms for waitAsync and 1→2→4ms for fast tasks, cancelling on settle', () => {
    const state: DrainWakeState = {};
    const delays: number[] = [];
    const armed = new Map<number, { id: number; cb: () => void; cleared: boolean }>();
    let latestId = 0;
    let nextId = 1;
    const latest = (): { id: number; cb: () => void; cleared: boolean } => armed.get(latestId)!;

    const ctrl = createDrainController(
      state,
      true,
      {
        setTimeout: ((cb: () => void, delay?: number) => {
          const id = nextId++;
          latestId = id;
          armed.set(id, { id, cb, cleared: false });
          delays.push(delay ?? 0);
          return id as unknown as ReturnType<typeof globalThis.setTimeout>;
        }) as typeof globalThis.setTimeout,
        clearTimeout: ((id: unknown) => {
          const entry = armed.get(id as number);
          if (entry !== undefined) entry.cleared = true;
        }) as typeof globalThis.clearTimeout,
        setImmediate: (cb: () => void) => {
          const id = nextId++;
          latestId = id;
          armed.set(id, { id, cb, cleared: false });
          return id;
        },
        clearImmediate: (id: unknown) => {
          const entry = armed.get(id as number);
          if (entry !== undefined) entry.cleared = true;
        },
      },
      undefined,
      () => {
        ctrl.park();
      },
      () => {
        ctrl.settlePump();
      },
    );

    const microtasks: Array<() => void> = [];
    const enqueue = (cb: () => void): void => {
      microtasks.push(cb);
    };
    const flushMicrotasks = (): void => {
      while (microtasks.length > 0) microtasks.shift()!();
    };

    // Atomics.waitAsync (fast = false): 1 → 2 → 4 → 8 → 16 → 16ms
    const doneWait = trackPlatformTaskIn(state, false, enqueue);
    expect(delays).toEqual([1]);
    for (let i = 0; i < 6; i++) {
      const t = latest();
      expect(t.cleared).toBe(false);
      t.cb();
    }
    expect(delays).toEqual([1, 1, 2, 4, 8, 16, 16]);

    // Settling the wait cancels the active pump timer and leaves zero timers armed.
    doneWait();
    doneWait(); // idempotent: never underflows
    expect(state.platformWaits).toBe(0);
    flushMicrotasks();
    expect(latest().cleared).toBe(true);

    // Async WebAssembly (fast = true): 1 → 2 → 4 → 4ms
    delays.length = 0;
    const doneFast = trackPlatformTaskIn(state, true, enqueue);
    expect(delays).toEqual([1]);
    for (let i = 0; i < 4; i++) latest().cb();
    expect(delays).toEqual([1, 1, 2, 4, 4]);

    doneFast();
    flushMicrotasks();
    expect(latest().cleared).toBe(true);
    ctrl.cleanup();
  });
});

describe('event-loop keepalive parking fault tests', () => {
  it('timer cancelled mid-wait wakes a parked drain immediately', async () => {
    ref();
    let settled = false;
    const drain = awaitDrain({ capMs: 60_000 }).then(() => {
      settled = true;
    });
    await hostTurn();
    await hostTurn();
    expect(settled).toBe(false);

    unref();
    await drain;
    expect(settled).toBe(true);
  });

  it('rapid ref/unref oscillation around refCount === 0 keeps unread loop events and settles on final unref', async () => {
    ref();
    const seen: string[] = [];
    let delivered!: () => void;
    const duringGapDelivered = new Promise<void>((resolve) => {
      delivered = resolve;
    });
    const drain = awaitDrain({ capMs: 5000 });
    await hostTurn();

    // Oscillate across 0 fifty times; brief refCount === 0 windows must not settle early
    // or drop readByLoop callbacks when another ref immediately re-holds the loop.
    for (let i = 0; i < 50; i++) {
      unref();
      if (i === 10) {
        readByLoop(() => {
          seen.push('during-gap');
          delivered();
        });
      }
      ref();
      if (i % 10 === 0) await hostTurn();
    }

    await duringGapDelivered;
    expect(seen).toEqual(['during-gap']);
    unref();
    await expect(drain).resolves.toBeUndefined();
  });

  it('exception in hasRef drain hook rejects cleanly without stranding sibling drains', async () => {
    ref();
    let shouldThrow = false;
    const marker = new Error('hasRef-boom');
    const throwingDrain = awaitDrain({
      hasRef: () => {
        if (shouldThrow) throw marker;
        return false;
      },
    });
    const siblingDrain = awaitDrain();

    await hostTurn();
    await hostTurn();
    shouldThrow = true;
    unref();

    await expect(throwingDrain).rejects.toBe(marker);
    await expect(siblingDrain).resolves.toBeUndefined();
  });

  it('exception in released drain hook rejects cleanly and cleans up', async () => {
    const marker = new Error('released-boom');
    const drain = awaitDrain({
      released: () => {
        throw marker;
      },
    });
    await expect(drain).rejects.toBe(marker);
  });

  it('nested async holds (ref, holdForHop, trackPlatformTask, host-async hold) keep drain parked until all settle', async () => {
    let resolveOuter!: (v: string) => void;
    let resolveInner!: (v: string) => void;
    const outer = hold(
      new Promise<string>((r) => {
        resolveOuter = r;
      }),
      true,
    );
    const inner = hold(
      new Promise<string>((r) => {
        resolveInner = r;
      }),
      true,
    );
    const releaseHop = holdForHop();
    const doneWait = trackPlatformTask(false);
    ref();

    let settled = false;
    const drain = awaitDrain({ capMs: 60_000 }).then(() => {
      settled = true;
    });

    await hostTurn();
    await hostTurn();
    expect(settled).toBe(false);

    // Release in staggered order: outer promise, then ref, then hop, then inner promise, then wait.
    resolveOuter('outer');
    await expect(outer).resolves.toBe('outer');
    await hostTurn();
    await hostTurn();
    expect(settled).toBe(false);

    unref();
    await hostTurn();
    await hostTurn();
    expect(settled).toBe(false);

    releaseHop();
    releaseHop(); // idempotent double release
    await hostTurn();
    await hostTurn();
    expect(settled).toBe(false);

    resolveInner('inner');
    await expect(inner).resolves.toBe('inner');
    doneWait();

    await drain;
    expect(settled).toBe(true);
  });

  it('drainProgramEntry with finite cap counts from entry completion (both pending and synchronous entries)', async () => {
    // 1. Async entry exceeding capMs while pending must NOT trip cap until after entry settles.
    ref();
    let t = 0;
    const queue: Array<() => void> = [];
    let finishEntry!: () => void;
    const entry = new Promise<void>((resolve) => {
      finishEntry = resolve;
    });
    const drain = drainProgramEntry(entry, {
      capMs: 50,
      scheduleMacrotask: (cb) => queue.push(cb),
      now: () => t,
    });
    queue.shift()!(); // t=0, entry pending
    t = 200; // well past 50ms cap, still pending
    queue.shift()!();
    finishEntry();
    await Promise.resolve();
    t = 240; // 40ms after entry settled (< 50ms cap)
    queue.shift()!();
    unref();
    queue.shift()!();
    queue.shift()!();
    await expect(drain).resolves.toBeUndefined();

    // 2. Parked real drainProgramEntry: parks while entry + ref are pending and settles cleanly on unref.
    ref();
    let finishParked!: () => void;
    const parkedEntry = new Promise<void>((resolve) => {
      finishParked = resolve;
    });
    const parkedDrain = drainProgramEntry(parkedEntry, { capMs: 60_000 });
    await hostTurn();
    finishParked();
    await hostTurn();
    unref();
    await expect(parkedDrain).resolves.toBeUndefined();
  });

  it('multiple concurrent drains both wake on rejection while parked', async () => {
    ref();
    const d1 = awaitDrain({ followed: true });
    const d2 = awaitDrain();
    await hostTurn();
    await hostTurn();
    recordRejection(new Error('parked-rejection'));
    await expect(d1).rejects.toThrow('parked-rejection');
    await expect(d2).rejects.toThrow('parked-rejection');
  });

  it('default awaitDrain yields to timers-phase callbacks queued before unref (e.g. signal delivery)', async () => {
    ref();
    const events: string[] = [];
    const drain = awaitDrain();
    await hostTurn();

    // Models `process-kill.ts` (`setTimeout(() => emit(signal), 0).unref()`) racing with `unref()`:
    // default drain ticks stay on `setTimeout(..., 0)` so timers queued before `unref()` run first.
    const sig = setTimeout(() => {
      events.push('signal');
    }, 0);
    sig.unref();
    unref();

    await drain;
    expect(events).toEqual(['signal']);
  });
});
