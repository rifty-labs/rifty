/**
 * H07: servers slower than one probe, and a port that refuses every GET at once. The real loop with
 * the panel's numbers on a manual clock. An abort does not reach the server: it renders each GET it
 * got, one given up too, and the frame's own GET of the page takes as long again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREVIEW_WARMUP_CONFIG as CFG, runPreviewAsk } from './preview-panel-core.ts';
import {
  PREVIEW_RETRY_CEILING_MS as CEILING,
  type PreviewWarmupHooks,
  runPreviewWarmup,
} from './preview-warmup.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** One probe slot: the cap and the wait after it. */
const ROUND = CFG.probeTimeoutMs + CFG.warmupIntervalMs;

/**
 * A server on a port. `takes(n)`: how long its n-th GET (1-based, probes and the page alike) takes,
 * from when it came; `null` = refused at once. `queue`: one GET at a time.
 */
function server(takes: (n: number) => number | null, queue = false) {
  const probes: AbortSignal[] = [];
  /** When each probe came. */
  const askedAt: number[] = [];
  /** Probes the panel still waits on. */
  const pending = new Set<AbortSignal>();
  let gets = 0;
  let busyUntil = 0;
  /** When the GET that comes now is answered; null = refused. */
  const get = (): number | null => {
    const ms = takes(++gets);
    if (ms === null) return null;
    busyUntil = queue ? Math.max(busyUntil, Date.now()) + ms : Date.now() + ms;
    return busyUntil;
  };
  return {
    probes,
    askedAt,
    pending,
    get gets() {
      return gets;
    },
    probe: (signal: AbortSignal): Promise<boolean> => {
      probes.push(signal);
      askedAt.push(Date.now());
      const at = get();
      if (at === null) return Promise.resolve(false);
      if (at === Date.now()) return Promise.resolve(true);
      pending.add(signal);
      return new Promise<boolean>((resolve) => {
        const answered = setTimeout(() => {
          pending.delete(signal);
          resolve(true);
        }, at - Date.now());
        signal.addEventListener('abort', () => {
          pending.delete(signal);
          clearTimeout(answered);
          resolve(false);
        });
      });
    },
    /** The frame's GET of the page: when its document comes. */
    page: () => get() ?? Number.POSITIVE_INFINITY,
  };
}

type Server = ReturnType<typeof server>;

/** One warm-up run (the panel's effect for a port, or a Reload) against `s`. */
function run(s: Server) {
  let alive = true;
  let announce = (): void => {};
  let documentAt = Number.POSITIVE_INFINITY;
  const start = Date.now();
  const late: [string, number][] = [];
  const shown: { at?: number; navigatedAt?: number; result?: string } = {};
  const hooks: PreviewWarmupHooks = {
    probe: s.probe,
    navigate: async () => {
      shown.navigatedAt = Date.now() - start;
      documentAt = s.page();
    },
    committed: () => Date.now() >= documentAt,
    late: (phase) => void late.push([phase, Date.now() - start]),
    wake: () =>
      new Promise<void>((resolve) => {
        announce = resolve;
      }),
    // As the panel's: a run that is over ends its wait.
    sleep: (ms, signal) =>
      new Promise<void>((done) => {
        const timer = setTimeout(done, ms);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          done();
        });
      }),
    now: Date.now,
  };
  const result = runPreviewWarmup(hooks, CFG, () => alive).then((r) => {
    shown.result = r;
    shown.at = Date.now() - start;
    return r;
  });
  return {
    result,
    shown,
    late,
    announce: () => announce(),
    /** Port changed, Stop, Reload or the panel closed: what the panel does on cleanup. */
    end: () => {
      alive = false;
      announce();
    },
  };
}

describe('a server slower than one probe on every GET', () => {
  // 4.2 s: the answer comes in the wait between two probes.
  for (const ms of [4_200, 4_500, 5_000, 9_000, 20_000]) {
    it(`answering in ${ms / 1000} s is shown on its first answer, the page's GET after it`, async () => {
      const s = server(() => ms);
      const r = run(s);
      await vi.advanceTimersByTimeAsync(2 * ms + CFG.commitIntervalMs);
      expect(r.shown).toEqual({ navigatedAt: ms, result: 'live', at: expect.any(Number) });
      expect(r.shown.at).toBeLessThanOrEqual(2 * ms + CFG.commitIntervalMs);
      // A probe out past its time is left to answer; the next one goes beside it.
      expect(s.gets).toBe(Math.ceil(ms / ROUND) + 1);
      // Its page takes longer than the 4 s the panel gives a document: told, then shown.
      expect(r.late.map(([phase]) => phase)).toEqual(['error']);
    });
  }

  it('Reload while it renders asks anew and is shown on that answer, not later', async () => {
    const ms = 5_000;
    const s = server(() => ms);
    const first = run(s);
    await vi.advanceTimersByTimeAsync(3_000);
    first.end();
    await expect(first.result).resolves.toBe('cancelled');
    expect(s.probes.every((signal) => signal.aborted)).toBe(true);
    const again = run(s);
    await vi.advanceTimersByTimeAsync(2 * ms + CFG.commitIntervalMs);
    expect(again.shown).toMatchObject({ navigatedAt: ms, result: 'live' });
    expect(first.shown.navigatedAt).toBeUndefined();
  });

  it('a cold first GET (10 s, then at once) is shown when the next probe is, as before', async () => {
    const s = server((n) => (n === 1 ? 10_000 : 0));
    const r = run(s);
    await vi.advanceTimersByTimeAsync(ROUND);
    expect(r.shown).toMatchObject({ navigatedAt: ROUND, result: 'live', at: ROUND });
    expect(s.gets).toBe(3);
  });

  it('one that renders a GET at a time, 5 s each, is shown on the first answer', async () => {
    const s = server(() => 5_000, true);
    const r = run(s);
    await vi.advanceTimersByTimeAsync(15_000 + CFG.commitIntervalMs);
    // The probe beside the first holds the page's GET up by one render.
    expect(r.shown).toMatchObject({ navigatedAt: 5_000, result: 'live' });
    expect(r.shown.at).toBeLessThanOrEqual(15_000 + CFG.commitIntervalMs);
  });

  // A declared ceiling, not a goal: the page's GET comes in the slow spell and waits it out in full. Before
  // H07 the answer at 30 s was dropped and this page came at 44 s.
  // TODO(backlog: playground/preview-page-asked-in-a-slow-spell)
  it('a render with a 30 s timeout to an API that is up at 40 s is shown at 60 s', async () => {
    const start = Date.now();
    const s = server(() => (Date.now() - start < 40_000 ? 30_000 : 0));
    const r = run(s);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.shown).toEqual({ navigatedAt: 30_000, result: 'live', at: 60_000 });
  });

  it('one whose later GETs are refused is shown on the first answer', async () => {
    const s = server((n) => (n === 1 ? 10_000 : n < 5 ? null : 0));
    const r = run(s);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.askedAt.length).toBeGreaterThan(1);
    expect(r.shown.navigatedAt).toBe(ROUND + 3 * CFG.warmupIntervalMs);

    const other = server((n) => (n === 1 ? 10_000 : null));
    const refused = run(other);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refused.shown.navigatedAt).toBe(10_000);
  });

  it('a silent one has 22 probes out at most: those before the notice, then one at a time', async () => {
    const s = server(() => 2 ** 31 - 1);
    const r = run(s);
    let most = 0;
    for (let t = 0; t < CFG.warmupTimeoutMs + 3_600_000; t += 100) {
      await vi.advanceTimersByTimeAsync(100);
      most = Math.max(most, s.pending.size);
    }
    // Started 4.4 s apart in 0..88 s: 21, and the one out now, given up at its cap.
    expect(most).toBe(Math.floor(CFG.warmupTimeoutMs / ROUND) + 2);
    r.end();
    await expect(r.result).resolves.toBe('cancelled');
    expect([...s.pending]).toEqual([]);
  });

  it('one that lost its first GETs and answers from 118 s on is asked then as before', async () => {
    const start = Date.now();
    const s = server(() => (Date.now() - start < 118_000 ? 2 ** 31 - 1 : 0));
    const r = run(s);
    await vi.advanceTimersByTimeAsync(300_000);
    // The turn that tells the notice, then caps of 4, 8 and 16 s, each with the wait after it.
    const told = Math.ceil(CFG.warmupTimeoutMs / ROUND) * ROUND;
    expect(r.late[0]).toEqual(['unreachable', told]);
    expect(r.shown.navigatedAt).toBe(told + 7 * CFG.probeTimeoutMs + 3 * CFG.warmupIntervalMs);
  });

  // 5 s: beside the second probe; 4.2 s: in the wait before it.
  for (const at of [5_000, 4_200]) {
    it(`an answer to a probe given up for an announce at ${at / 1000} s does not count`, async () => {
      const s = server(() => 6_000);
      const r = run(s);
      await vi.advanceTimersByTimeAsync(at);
      r.announce();
      await vi.advanceTimersByTimeAsync(0);
      expect(s.probes.map((signal) => signal.aborted).lastIndexOf(true)).toBe(s.probes.length - 2);
      await vi.advanceTimersByTimeAsync(5_999);
      expect(r.shown.navigatedAt).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(r.shown.navigatedAt).toBe(at + 6_000);
    });
  }

  it('nor does one already in as its probe is given up, nor one of a run that is over', async () => {
    const s = server(() => 2 ** 31 - 1);
    // The panel's probe still reads the answer when the abort comes.
    let answer = (_ok: boolean): void => {};
    const { probe } = s;
    s.probe = (signal) => {
      void probe(signal);
      return s.probes.length > 1
        ? new Promise(() => {})
        : new Promise((resolve) => {
            answer = resolve;
          });
    };
    const r = run(s);
    await vi.advanceTimersByTimeAsync(1_000);
    r.announce();
    await vi.advanceTimersByTimeAsync(0);
    answer(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(r.shown.navigatedAt).toBeUndefined();
    r.end();

    const other = server(() => 6_000);
    const old = run(other);
    await vi.advanceTimersByTimeAsync(5_000);
    old.end();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(old.shown).toMatchObject({ result: 'cancelled' });
    expect(old.shown.navigatedAt).toBeUndefined();
  });
});

describe('a port that refuses every GET at once', () => {
  it('is asked as ever till the notice, then ever less often, up to the ceiling', async () => {
    const s = server(() => null);
    const r = run(s);
    await vi.advanceTimersByTimeAsync(CFG.warmupTimeoutMs);
    expect(r.late.map(([phase]) => phase)).toEqual(['unreachable']);
    const atNotice = s.gets;
    expect(atNotice).toBe(CFG.warmupTimeoutMs / CFG.warmupIntervalMs + 1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    // 400 ms apart, an hour is 9000 GETs.
    const atCeiling = 3_600_000 / CEILING;
    expect(s.gets - atNotice).toBeGreaterThanOrEqual(atCeiling);
    expect(s.gets - atNotice).toBeLessThanOrEqual(atCeiling + 10);
    r.end();
    await expect(r.result).resolves.toBe('cancelled');
  });

  it('one that comes up after 5 min is shown within the ceiling', async () => {
    let up = false;
    const s = server(() => (up ? 0 : null));
    const r = run(s);
    await vi.advanceTimersByTimeAsync(300_000);
    up = true;
    await vi.advanceTimersByTimeAsync(CEILING);
    expect(r.shown.result).toBe('live');
  });

  it('one that comes up slow is asked again right after a probe out of time', async () => {
    let up = false;
    const s = server(() => (up ? 5_000 : null));
    const r = run(s);
    await vi.advanceTimersByTimeAsync(300_000);
    up = true;
    const before = s.askedAt.length;
    await vi.advanceTimersByTimeAsync(30_000);
    const [first = 0, second = 0] = s.askedAt.slice(before);
    expect(second - first).toBe(ROUND);
    expect(r.shown.navigatedAt).toBeDefined();
  });

  it('refused once more after an announce, it is asked again as soon as at first', async () => {
    const s = server(() => null);
    const r = run(s);
    await vi.advanceTimersByTimeAsync(CFG.warmupTimeoutMs + 600_000);
    r.announce();
    await vi.advanceTimersByTimeAsync(0);
    const before = s.gets;
    await vi.advanceTimersByTimeAsync(2 * CFG.warmupIntervalMs);
    expect(s.gets).toBeGreaterThan(before);
    r.end();
    await expect(r.result).resolves.toBe('cancelled');
  });

  it('an announce asks again at once, however long the wait between asks has grown', async () => {
    const s = server(() => null);
    const r = run(s);
    await vi.advanceTimersByTimeAsync(CFG.warmupTimeoutMs + 600_000);
    const before = s.gets;
    r.announce();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.gets).toBe(before + 1);
    r.end();
    await expect(r.result).resolves.toBe('cancelled');
  });
});

describe('[fault: cancel mid-probe] a run that ends (other port, Stop, Reload, panel closed)', () => {
  const cases: [string, () => Server, number][] = [
    ['with one probe out', () => server(() => 5_000), 2_000],
    // 15 probes out: none has answered, each next one went beside the last.
    ['with probes out beside each other', () => server(() => 2 ** 31 - 1), 14 * ROUND + 1],
    ['while it waits between asks, past the notice', () => server(() => null), 200_000],
    ['while its page loads', () => server(() => 5_000), 7_000],
  ];
  for (const [what, make, after] of cases) {
    it(`${what} ends every request and leaves no timer`, async () => {
      const s = make();
      const r = run(s);
      await vi.advanceTimersByTimeAsync(after);
      const gets = s.gets;
      r.end();
      await expect(r.result).resolves.toBe('cancelled');
      expect([...s.pending]).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(s.gets).toBe(gets);
    });
  }

  it("the panel's own wait between asks ends with the run", async () => {
    let alive = true;
    let wake = (): void => {};
    const asked = runPreviewAsk('/preview/4310/', {
      fetchImpl: () => Promise.reject(new TypeError('refused')),
      armWake: () =>
        new Promise((resolve) => {
          wake = resolve;
        }),
      isAlive: () => alive,
    });
    await vi.advanceTimersByTimeAsync(200_000);
    alive = false;
    wake();
    await asked;
    expect(vi.getTimerCount()).toBe(0);
  });
});
