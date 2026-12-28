import { afterEach, describe, expect, it, vi } from 'vitest';
import { type PreviewWarmupHooks, runPreviewWarmup } from './preview-warmup.ts';

const CFG = {
  warmupTimeoutMs: 90_000,
  warmupIntervalMs: 400,
  probeTimeoutMs: 4_000,
  commitTimeoutMs: 4_000,
  commitIntervalMs: 200,
};

/** Manual clock: `sleep` advances it and resolves; `wake` is armed per call. */
function makeWorld(overrides: Record<string, unknown> = {}) {
  let clock = 0;
  let wakeResolve: (() => void) | null = null;
  const hooks = {
    probe: vi.fn(async () => true),
    navigate: vi.fn(async () => {}),
    committed: vi.fn(() => true),
    late: vi.fn(),
    wake: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          wakeResolve = resolve;
        }),
    ),
    sleep: vi.fn((ms: number) => {
      clock += ms;
      return Promise.resolve();
    }),
    now: () => clock,
    ...overrides,
  };
  return { hooks, fireWake: () => wakeResolve?.() };
}

describe('runPreviewWarmup', () => {
  it('goes live with ZERO interval waits when probe and commit succeed at once', async () => {
    const { hooks } = makeWorld({
      // A sleep here would mean we waited an interval we did not need.
      sleep: vi.fn(() => new Promise<void>(() => {})),
    });
    await expect(runPreviewWarmup(hooks, CFG, () => true)).resolves.toBe('live');
    expect(hooks.navigate).toHaveBeenCalledTimes(1);
    expect(hooks.sleep).not.toHaveBeenCalled();
  });

  it('an external wake() re-probes immediately instead of waiting out the interval', async () => {
    const { hooks, fireWake } = makeWorld({
      probe: vi.fn(async () => false),
      sleep: vi.fn(() => new Promise<void>(() => {})), // interval never elapses
    });
    hooks.probe.mockResolvedValueOnce(false).mockResolvedValue(true);
    const result = runPreviewWarmup(hooks, CFG, () => true);
    await vi.waitFor(() => expect(hooks.wake).toHaveBeenCalled());
    fireWake();
    await expect(result).resolves.toBe('live');
    expect(hooks.probe).toHaveBeenCalledTimes(2);
  });

  it('a wake() DURING a hung probe aborts it and re-probes immediately', async () => {
    // A probe launched before the preview bridge is wired hangs in the SW
    // ready-wait up to probeTimeoutMs; the dev-server announce must not wait it out.
    let firstProbeSignal: AbortSignal | undefined;
    let probeCalls = 0;
    const { hooks, fireWake } = makeWorld({
      probe: vi.fn((signal: AbortSignal) => {
        probeCalls += 1;
        if (probeCalls > 1) return Promise.resolve(true);
        firstProbeSignal = signal;
        return new Promise<boolean>((resolve) => {
          signal.addEventListener('abort', () => resolve(false), { once: true });
        });
      }),
      sleep: vi.fn(() => new Promise<void>(() => {})), // interval never elapses
    });
    const result = runPreviewWarmup(hooks, CFG, () => true);
    await vi.waitFor(() => expect(hooks.wake).toHaveBeenCalled());
    fireWake();
    await expect(result).resolves.toBe('live');
    expect(firstProbeSignal?.aborted).toBe(true);
    expect(probeCalls).toBe(2);
    expect(hooks.sleep).not.toHaveBeenCalled();
  });

  it('a server silent past the limit is unreachable, never navigated to, and live once it answers', async () => {
    // Regression: the old "commit phase is the arbiter" path navigated after the
    // probe deadline and counted a committed SW 503 error page as live — a dead
    // dev server showed a LIVE preview (and the bench measured it as a real boot).
    // `unreachable` (no upstream response yet) is distinct from `error` (route
    // responded, frame didn't commit) so the UI can't claim "the route responds"
    // without proof.
    const late = vi.fn(() => expect(hooks.navigate).not.toHaveBeenCalled());
    let probesSince = 0;
    const { hooks } = makeWorld({
      late,
      probe: vi.fn(async () => late.mock.calls.length > 0 && ++probesSince === 3),
    });
    await expect(runPreviewWarmup(hooks, CFG, () => true)).resolves.toBe('live');
    // Answered: from here on only the page is late.
    expect(late.mock.calls).toEqual([['unreachable'], ['error']]);
    expect(probesSince).toBe(3);
    expect(hooks.navigate).toHaveBeenCalledTimes(1);
  });

  describe('past the first-answer limit', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A server that takes `ms` for an answer; a probe given up is no answer. */
    function slowServer(ms: number) {
      vi.useFakeTimers();
      return makeWorld({
        now: Date.now,
        sleep: vi.fn((given: number) => new Promise<void>((done) => setTimeout(done, given))),
        probe: vi.fn(
          (signal: AbortSignal) =>
            new Promise<boolean>((resolve) => {
              const answer = setTimeout(() => resolve(true), ms);
              signal.addEventListener('abort', () => {
                clearTimeout(answer);
                resolve(false);
              });
            }),
        ),
      }).hooks;
    }

    it('a server that needs longer than one probe gets the time', async () => {
      const result = runPreviewWarmup(slowServer(5_000), CFG, () => true);
      await vi.advanceTimersByTimeAsync(110_000);
      await expect(result).resolves.toBe('live');
    });

    it('one that refuses at once for an hour, then needs a second, gets it', async () => {
      const back = CFG.warmupTimeoutMs + 3_600_000;
      const slow: PreviewWarmupHooks = slowServer(1_000);
      const start = Date.now();
      const probe = vi.fn(async (signal: AbortSignal) =>
        Date.now() - start < back ? false : slow.probe(signal),
      );
      const result = runPreviewWarmup({ ...slow, probe }, CFG, () => true);
      await vi.advanceTimersByTimeAsync(back + 10_000);
      await expect(Promise.race([result, 'still waits'])).resolves.toBe('live');
    });

    it('a probe given up for an announce does not give the next one longer', async () => {
      let alive = true;
      let announce = (): void => {};
      const silent: PreviewWarmupHooks = slowServer(2 ** 31 - 1);
      const signals: AbortSignal[] = [];
      const late = vi.fn();
      const hooks: PreviewWarmupHooks = {
        ...silent,
        late,
        probe: (signal) => {
          signals.push(signal);
          return silent.probe(signal);
        },
        wake: () =>
          new Promise<void>((resolve) => {
            announce = resolve;
          }),
      };
      const result = runPreviewWarmup(hooks, CFG, () => alive);
      while (late.mock.calls.length === 0) await vi.advanceTimersByTimeAsync(100);
      for (let i = 0; i < 5; i += 1) {
        announce();
        await vi.advanceTimersByTimeAsync(0);
      }
      const last = signals.at(-1);
      expect(last?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(CFG.probeTimeoutMs);
      expect(last?.aborted).toBe(true);
      alive = false;
      announce();
      await vi.advanceTimersByTimeAsync(CFG.warmupIntervalMs);
      await expect(result).resolves.toBe('cancelled');
    });

    it('a silent one gets ever fewer probes', async () => {
      const hooks = slowServer(2 ** 31 - 1);
      let alive = true;
      const result = runPreviewWarmup(hooks, CFG, () => alive);
      await vi.advanceTimersByTimeAsync(CFG.warmupTimeoutMs + CFG.probeTimeoutMs);
      const before = hooks.probe.mock.calls.length;
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(hooks.probe.mock.calls.length - before).toBeLessThanOrEqual(10);
      alive = false;
      await vi.advanceTimersByTimeAsync(4 * 3_600_000);
      await expect(result).resolves.toBe('cancelled');
    });
  });

  it('a run that is over before the document limit says nothing: the next one owns the phase', async () => {
    let alive = true;
    const { hooks } = makeWorld({
      committed: vi.fn(() => false),
      sleep: vi.fn(async () => {
        alive = false;
      }),
    });
    await expect(runPreviewWarmup(hooks, CFG, () => alive)).resolves.toBe('cancelled');
    expect(hooks.late).not.toHaveBeenCalled();
  });

  it('nor does one that is over in the last interval before the first-answer limit', async () => {
    let clock = 0;
    let alive = true;
    const { hooks } = makeWorld({
      now: () => clock,
      probe: vi.fn(async () => false),
      sleep: vi.fn(async () => {
        clock = CFG.warmupTimeoutMs;
        alive = false;
      }),
    });
    await expect(runPreviewWarmup(hooks, CFG, () => alive)).resolves.toBe('cancelled');
    expect(hooks.late).not.toHaveBeenCalled();
    expect(hooks.probe).toHaveBeenCalledTimes(1);
  });

  it('a run that is over while it probes aborts the probe', async () => {
    let alive = true;
    let signal: AbortSignal | undefined;
    const { hooks, fireWake } = makeWorld({
      probe: vi.fn((given: AbortSignal) => {
        signal = given;
        return new Promise<boolean>(() => {});
      }),
    });
    const result = runPreviewWarmup(hooks, CFG, () => alive);
    alive = false;
    fireWake();
    await expect(result).resolves.toBe('cancelled');
    expect(signal?.aborted).toBe(true);
  });

  /** The commit wait has run out. From then on each look is a turn of its own. */
  async function lateWorld() {
    const page = { committed: false, alive: true };
    let clock = 0;
    const world = makeWorld({
      now: () => clock,
      committed: vi.fn(() => page.committed),
      sleep: vi.fn((ms: number) => {
        clock += ms;
        return new Promise<void>((done) => setTimeout(done));
      }),
    });
    const result = runPreviewWarmup(world.hooks, CFG, () => page.alive);
    await vi.waitFor(() => expect(world.hooks.late.mock.calls).toEqual([['error']]));
    return { ...world, page, result };
  }

  it('a navigation that has not committed in time is late, not over: its document makes it live, loaded or not', async () => {
    const { hooks, page, result } = await lateWorld();
    page.committed = true;
    await expect(result).resolves.toBe('live');
    expect(hooks.navigate).toHaveBeenCalledTimes(1);
  });

  it('a late load that is not the document leaves it late, and is told once', async () => {
    const { hooks, fireWake, page, result } = await lateWorld();
    const checks = hooks.committed.mock.calls.length;
    fireWake();
    await vi.waitFor(() => expect(hooks.committed.mock.calls.length).toBeGreaterThan(checks + 2));
    expect(hooks.late).toHaveBeenCalledTimes(1);
    page.committed = true;
    await expect(result).resolves.toBe('live');
  });

  it('a late document of a run that is over (port changed, Reload, closed) counts for nothing', async () => {
    const { fireWake, page, result } = await lateWorld();
    page.alive = false;
    page.committed = true;
    fireWake();
    await expect(result).resolves.toBe('cancelled');
  });

  it('returns cancelled and never navigates once alive flips during probing', async () => {
    let alive = true;
    const { hooks } = makeWorld({
      probe: vi.fn(async () => {
        alive = false;
        return false;
      }),
    });
    await expect(runPreviewWarmup(hooks, CFG, () => alive)).resolves.toBe('cancelled');
    expect(hooks.navigate).not.toHaveBeenCalled();
  });
});
