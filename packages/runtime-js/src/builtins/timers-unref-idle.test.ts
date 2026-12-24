/**
 * #935: an unref'd timer that comes due once nothing holds the loop never runs (Node 24.16.0:
 * `tools/node-parity-runner/cases/timers/unref-at-idle.case.ts`), though the drain still confirms
 * idleness for one more host task. The drain's ticks are run by hand; a real wait between its two
 * idle samples is the window the timer comes due in. The drain's settling is where its process exits
 * (no task between): no process here, so what outlives it goes on, as a server's would. On the real
 * clock every due time sits ≥2× from the release that decides it; shorter ones run on the supplied
 * clock (the keepalive's `hostNow`, an OS reading).
 */
import { admitPool, deferPool } from '@riftydev/io';
import { afterEach, describe, expect, it } from 'vitest';
import {
  awaitDrain,
  drainProgramEntry,
  loaderHold,
  ref,
  resetKeepalive,
  unref,
} from '../internal/event-loop-keepalive.ts';
import { forgetUncountedSources, markUncountedSource } from '../internal/pending-imports.ts';
import { holdHostIo } from './host-async-hold.ts';
import {
  clearTimeout,
  queueIoCompletion,
  setImmediate,
  setInterval,
  setTimeout,
} from './timers.ts';

const hostSetTimeout = globalThis.setTimeout;
const wait = (ms: number) => new Promise<void>((resolve) => hostSetTimeout(resolve, ms));
/** The thread busy for `ms`: the program's own work, past a timer's due time. */
const busy = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

afterEach(() => resetKeepalive());

/** The keepalive's clock (`performance.now`): a reading the OS supplies. */
const clock = (globalThis as unknown as Record<symbol, { hostNow: () => number }>)[
  Symbol.for('rifty.runtime-js.event-loop-keepalive.v1')
]!;
/** Runs `body` with the clock frozen at `at`: host timers fire while it still reads before their due. */
async function frozen(at: number, body: () => Promise<void>) {
  const real = clock.hostNow;
  clock.hostNow = () => at;
  try {
    await body();
  } finally {
    clock.hostNow = real;
  }
}
type Unref = { unref(): unknown };

function drain(hasRef?: () => boolean) {
  const ticks: Array<() => void> = [];
  const drained = awaitDrain({
    hasRef,
    scheduleMacrotask: (tick) => ticks.push(tick),
  });
  return { drained, tick: () => ticks.shift()!() };
}

describe('unref timers at an idle loop (#935)', () => {
  it.each([
    ['setTimeout', 'the supplied clock', 1],
    ['setInterval', 'the supplied clock', 1],
    ['setTimeout', 'the real clock', 20],
    ['setInterval', 'the real clock', 20],
  ] as const)(
    'an unref %s due between the idle samples (%s, %i ms) has not run when the drain settles; after, it goes on',
    async (method, on, ms) => {
      const ran: string[] = [];
      let timer: Unref | undefined;
      const run = async () => {
        timer = (method === 'setTimeout' ? setTimeout : setInterval)(
          () => ran.push('U'),
          ms,
        ) as unknown as Unref;
        timer.unref();
        const { drained, tick } = drain();
        tick(); // first idle sample
        await wait(2 * ms + 10);
        tick(); // confirmed
        await drained;
        expect(ran).toEqual([]);
      };
      await (on === 'the real clock' ? run() : frozen(1000.5, run));
      await wait(2 * ms + 10);
      expect(ran[0]).toBe('U');
      clearTimeout(timer as never);
    },
  );

  it('a program that made a source rifty cannot count (ADR-0447): it runs during the confirmation, as before #935', async () => {
    const ran: string[] = [];
    markUncountedSource(); // `new MessageChannel()` in a realm with ADR-0447 installed
    try {
      (setTimeout(() => ran.push('U'), 20) as unknown as Unref).unref();
      const { drained, tick } = drain();
      tick();
      await wait(50);
      tick();
      await drained;
      expect(ran).toEqual(['U']);
    } finally {
      forgetUncountedSources();
    }
  });

  it('a caller hold that revives the idle loop runs the parked timer', async () => {
    const ran: string[] = [];
    let listening = false;
    (setTimeout(() => ran.push('U'), 20) as unknown as Unref).unref();
    const { drained, tick } = drain(() => listening);
    tick();
    await wait(50);
    expect(ran).toEqual([]);
    listening = true; // a server listens: no handle counted, the drain sees the hold
    tick();
    await wait(20);
    expect(ran).toEqual(['U']);
    listening = false;
    tick();
    tick();
    await drained;
  });

  it.each([
    ['immediate', 'its callback'],
    ['immediate', 'a job it queued'],
    ['I/O completion', 'its callback'],
    ['I/O completion', 'a job it queued'],
  ] as const)(
    'released by the last %s, busy 10 ms in %s: one due in 1 ms runs',
    async (turn, where) => {
      // Node's pass after the check or poll phase reads the time after every job (`setImmediate(()=>
      // {setTimeout(()=>out('U'),1).unref();queueMicrotask(()=>busy(10))})` → `U`, 30/30); rifty cannot
      // know when they end: as on `main`.
      const ran: string[] = [];
      const { drained, tick } = drain();
      (turn === 'immediate' ? setImmediate : queueIoCompletion)(() => {
        (setTimeout(() => ran.push('U'), 1) as unknown as Unref).unref();
        if (where === 'its callback') busy(10);
        else queueMicrotask(() => busy(10));
        ran.push('I');
      });
      await wait(40);
      expect(ran).toEqual(['I', 'U']);
      tick();
      tick();
      await drained;
    },
  );

  it('ref work that lands during the confirmation revives the loop: the due unref timer runs first', async () => {
    const ran: string[] = [];
    (setTimeout(() => ran.push('U'), 20) as unknown as Unref).unref();
    const { drained, tick } = drain();
    tick();
    await wait(50);
    setTimeout(() => ran.push('R'), 0); // as soon as the parked one: Node's pass runs U first
    tick(); // held again: the drain goes on
    await wait(30);
    expect(ran).toEqual(['U', 'R']);
    tick();
    tick();
    await drained;
  });

  it('a ref handle that outlives the due time runs it; so does a caller hold', async () => {
    const ran: string[] = [];
    let listening = false;
    const { drained, tick } = drain(() => listening);
    ref();
    (setTimeout(() => ran.push('U1'), 1) as unknown as Unref).unref();
    await wait(20);
    unref();
    listening = true;
    (setTimeout(() => ran.push('U2'), 1) as unknown as Unref).unref();
    tick();
    await wait(20);
    expect(ran).toEqual(['U1', 'U2']);
    listening = false;
    tick();
    tick();
    await drained;
  });

  it.each(['before', 'after'] as const)(
    'released in the entry before its due time, the drain begun %s: it never runs',
    async (begun) => {
      const ran: string[] = [];
      const pending = begun === 'before' ? drain() : undefined;
      const timer = setTimeout(() => ran.push('U'), 20) as unknown as Unref;
      timer.unref(); // the program's first run ends holding nothing: the loop's last release
      const { drained, tick } = pending ?? drain();
      tick();
      await wait(50);
      tick();
      await drained;
      expect(ran).toEqual([]);
      clearTimeout(timer as never);
    },
  );

  it.each(['a job after it ran', 'its last statement'] as const)(
    'a program entry loaded over later turns, its loader hold released in %s: one due later never runs',
    async (released) => {
      // The shared realm's entry import holds the loop until a job after the evaluation (ADR-0594 §7):
      // rifty's loader hold, no handle of Node's; its end is the loop's last release.
      const ran: string[] = [];
      const ticks: Array<() => void> = [];
      let evaluated!: () => void;
      const drained = drainProgramEntry(
        new Promise<void>((resolve) => {
          evaluated = resolve;
        }),
        {
          scheduleMacrotask: (tick) => ticks.push(tick),
        },
      );
      loaderHold(true);
      ticks.shift()!(); // the drain's turn while the entry loads
      await wait(1);
      (setTimeout(() => ran.push('U'), 20) as unknown as Unref).unref();
      if (released === 'its last statement') loaderHold(false);
      evaluated();
      if (released === 'a job after it ran') queueMicrotask(() => loaderHold(false));
      await wait(50);
      ticks.shift()!();
      ticks.shift()!();
      await drained;
      expect(ran).toEqual([]);
    },
  );

  it.each(['before', 'after'] as const)(
    "a host callback while the loader holds the entry, U armed in it, work past its due, the drain begun %s the loader's release: it runs",
    async (begun) => {
      // Node: `await crypto.subtle.digest('SHA-256',new Uint8Array(1));setTimeout(()=>out('U'),1).unref();
      // busy(20)` (`.mjs`) → `U` (20/20): the callback ran in Node's running loop.
      const ran: string[] = [];
      let pending: ReturnType<typeof drain> | undefined;
      if (begun === 'before') pending = drain();
      loaderHold(true);
      const release = holdHostIo();
      await new Promise<void>((resolve) => hostSetTimeout(resolve, 0));
      release();
      (setTimeout(() => ran.push('U'), 1) as unknown as Unref).unref();
      busy(20);
      loaderHold(false);
      pending ??= drain();
      await wait(30);
      expect(ran).toEqual(['U']);
      pending.tick();
      pending.tick();
      await pending.drained;
    },
  );

  it.each([
    ['deferPool', deferPool],
    ['admitPool', admitPool],
  ] as const)(
    'a pool completion rifty delivers without a host turn (%s), U armed in it, work past its due: it runs',
    async (_name, complete) => {
      // Node: `require('crypto').randomBytes(8,()=>{setTimeout(()=>out('U'),1).unref();busy(20)})` → `U`
      // (20/20); rifty answers it in a microtask (`dns.lookup('localhost')`: in the call).
      const ran: string[] = [];
      const { drained, tick } = drain();
      complete(() => {
        (setTimeout(() => ran.push('U'), 1) as unknown as Unref).unref();
        busy(20);
      });
      await wait(30);
      expect(ran).toEqual(['U']);
      tick();
      tick();
      await drained;
    },
  );

  it("released by a host callback before the drain's first turn, busy past its due time: it runs", async () => {
    // Held when the entry ended: Node's loop started, and its pass after the callback runs it.
    const ran: string[] = [];
    const { drained, tick } = drain();
    ref(); // a host operation (a port, crypto.subtle, a Worker)
    hostSetTimeout(() => {
      busy(10);
      unref();
    }, 0); // first: the timer below comes due while it runs
    (setTimeout(() => ran.push('U'), 1) as unknown as Unref).unref();
    await wait(30);
    expect(ran).toEqual(['U']);
    tick();
    tick();
    await drained;
  });

  it("a host promise's hold ends, the guest's job behind it busy past its due time: it runs", async () => {
    // rifty's reaction releases before the guest's: Node's pass time is unknown, so nothing parks.
    const ran: string[] = [];
    const { drained, tick } = drain();
    const release = holdHostIo();
    (setTimeout(() => ran.push('U'), 10) as unknown as Unref).unref();
    void new Promise<void>((resolve) => hostSetTimeout(resolve, 0))
      .then(release)
      .then(() => busy(10));
    await wait(40);
    expect(ran).toEqual(['U']);
    tick();
    tick();
    await drained;
  });

  it("U armed and unref'd in a job behind a host promise's reaction, a later job busy past its due: it runs", async () => {
    // Node: `crypto.subtle.digest('SHA-256',new Uint8Array(1)).then(()=>{setTimeout(()=>out('U'),1)
    // .unref();queueMicrotask(()=>busy(10))})` → `U` (30/30).
    const ran: string[] = [];
    const { drained, tick } = drain();
    const release = holdHostIo();
    void new Promise<void>((resolve) => hostSetTimeout(resolve, 0)).then(release).then(() => {
      (setTimeout(() => ran.push('U'), 1) as unknown as Unref).unref();
      queueMicrotask(() => busy(10));
    });
    await wait(40);
    expect(ran).toEqual(['U']);
    tick();
    tick();
    await drained;
  });

  it("released by a host callback outside rifty's queues (a socket's close), U armed in a later job busy past its due: it runs", async () => {
    // Node: `const s=require('net').createServer().listen(0,()=>{s.close(()=>{Promise.resolve().then(()=>
    // {setTimeout(()=>out('U'),1).unref();queueMicrotask(()=>busy(10))})})})` → `U` (30/30).
    const ran: string[] = [];
    const { drained, tick } = drain();
    ref(); // the socket
    hostSetTimeout(() => {
      unref();
      void Promise.resolve().then(() => {
        (setTimeout(() => ran.push('U'), 1) as unknown as Unref).unref();
        queueMicrotask(() => busy(10));
      });
    }, 0);
    await wait(40);
    expect(ran).toEqual(['U']);
    tick();
    tick();
    await drained;
  });

  it('an entry that settles in a timers pass (top-level await on a ref timer): U due in that pass runs', async () => {
    // Node, `--input-type=module`: `let d;const p=new Promise(r=>d=r);setTimeout(d,10);
    // setTimeout(()=>out('U'),10).unref();busy(30);await p` → `U` (10/10).
    const ran: string[] = [];
    const ticks: Array<() => void> = [];
    let settle!: () => void;
    const drained = drainProgramEntry(
      new Promise<void>((resolve) => {
        settle = resolve;
      }),
      { scheduleMacrotask: (tick) => ticks.push(tick) },
    );
    setTimeout(() => settle(), 10);
    (setTimeout(() => ran.push('U'), 10) as unknown as Unref).unref();
    busy(30);
    await wait(30);
    expect(ran).toEqual(['U']);
    ticks.shift()!();
    ticks.shift()!();
    await drained;
  });

  it('released by a timer callback that stays busy past its due time: it never runs', async () => {
    // Node's pass reads the time once, before the callback.
    const ran: string[] = [];
    const { drained, tick } = drain();
    setTimeout(() => {
      (setTimeout(() => ran.push('U'), 3) as unknown as Unref).unref();
      busy(10);
      ran.push('R');
    }, 1);
    await wait(30);
    expect(ran).toEqual(['R']);
    tick();
    tick();
    await drained;
  });
});

describe('loop time of a timer pass (libuv: at least its due time, never back)', () => {
  // A host timer may fire while the clock still reads before its due time (Node's ms timers vs
  // `performance.now`); a firing timer's pass is at its due time all the same.
  type Stamped = { unref(): unknown; _idleStart: number };
  function sameDue() {
    const ran: string[] = [];
    const pending = drain();
    const r = setTimeout(() => {
      ran.push('R');
      (setTimeout(() => ran.push('L'), 1) as unknown as Stamped).unref();
    }, 1) as unknown as Stamped;
    const u = setTimeout(() => ran.push('U'), 1) as unknown as Stamped;
    u.unref();
    // Armed across a ms boundary, U is due a ms later: Node's pass leaves it too.
    return { ran, same: r._idleStart === u._idleStart, ...pending };
  }

  it('the clock still reads the arming time when both fire: U of the same due runs, L armed in R waits', async () => {
    await frozen(1000.5, async () => {
      const { ran, drained, tick } = sameDue();
      await wait(15);
      expect(ran).toEqual(['R', 'U']);
      tick();
      tick();
      await drained;
    });
  });

  it("released in a job of the pass's callback: U of the same due still runs", async () => {
    const ran: string[] = [];
    const { drained, tick } = drain();
    const h = setInterval(() => {}, 1e6); // a handle the callback's job releases
    type Timer = { _idleStart: number; unref(): unknown };
    const arm = (): [Timer, Timer] => [
      setTimeout(() => {
        ran.push('R');
        queueMicrotask(() => clearTimeout(h as never));
      }, 1) as unknown as Timer,
      setTimeout(() => ran.push('U'), 1) as unknown as Timer,
    ];
    // Both armed in one ms: the same due, as the row says (a ms boundary between them is another case).
    let [r, u] = arm();
    while (r._idleStart !== u._idleStart) {
      clearTimeout(r as never);
      clearTimeout(u as never);
      [r, u] = arm();
    }
    u.unref();
    await wait(20);
    expect(ran).toEqual(['R', 'U']);
    tick();
    tick();
    await drained;
  });

  it.each([1, 2, 3])(
    'released %i job(s) deep after a timer that fired before the clock reached its due: U of the same due runs',
    async (depth) => {
      // Node: `const h=setInterval(()=>{},1e3);setTimeout(()=>{Promise.resolve().then(()=>{}).then(()=>
      // {clearInterval(h);out('rel')})},10);setTimeout(()=>out('U'),10).unref()` → `rel U` (20/20).
      await frozen(1000.5, async () => {
        const ran: string[] = [];
        const { drained, tick } = drain();
        const h = setInterval(() => {}, 1e6); // a handle the job releases
        setTimeout(() => {
          ran.push('R');
          let job: Promise<unknown> = Promise.resolve();
          for (let i = 1; i < depth; i++) job = job.then(() => {});
          void job.then(() => clearTimeout(h as never));
        }, 1);
        (setTimeout(() => ran.push('U'), 1) as unknown as Unref).unref();
        await wait(20);
        expect(ran).toEqual(['R', 'U']);
        tick();
        tick();
        await drained;
      });
    },
  );

  it('on the real clock, 300 times', async () => {
    let wrong = 0;
    for (let i = 0; i < 300; i++) {
      const { ran, same, drained, tick } = sameDue();
      await wait(4);
      if (same && ran.join() !== 'R,U') wrong++;
      tick();
      tick();
      await drained;
      resetKeepalive();
    }
    expect(wrong).toBe(0);
  });

  it('released two jobs deep, on the real clock, 600 times (a host timer fires early by it ~0.5%)', async () => {
    let wrong = 0;
    for (let i = 0; i < 600; i++) {
      const ran: string[] = [];
      const { drained, tick } = drain();
      const h = setInterval(() => {}, 1e6);
      const r = setTimeout(() => {
        ran.push('R');
        void Promise.resolve()
          .then(() => {})
          .then(() => clearTimeout(h as never));
      }, 1) as unknown as Stamped;
      const u = setTimeout(() => ran.push('U'), 1) as unknown as Stamped;
      u.unref();
      await wait(4);
      if (r._idleStart === u._idleStart && ran.join() !== 'R,U') wrong++;
      tick();
      tick();
      await drained;
      resetKeepalive();
    }
    expect(wrong).toBe(0);
  });
});
