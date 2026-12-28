import { describe, expect, it, vi } from 'vitest';
import { runPreviewWarmup } from './preview-warmup.ts';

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

  it('probes that never see an upstream response end in unreachable — NO navigation, no false live', async () => {
    // Regression: the old "commit phase is the arbiter" path navigated after the
    // probe deadline and counted a committed SW 503 error page as live — a dead
    // dev server showed a LIVE preview (and the bench measured it as a real boot).
    // `unreachable` (never an upstream response) is distinct from `error` (route
    // responded, frame didn't commit) so the UI can't claim "the route responds"
    // without proof.
    const { hooks } = makeWorld({
      probe: vi.fn(async () => false),
      committed: vi.fn(() => true), // the 503 error page DOES commit — must not count
    });
    await expect(runPreviewWarmup(hooks, CFG, () => true)).resolves.toBe('unreachable');
    expect(hooks.navigate).not.toHaveBeenCalled();
    expect(hooks.committed).not.toHaveBeenCalled();
  });

  /** The commit wait has run out; only the frame's `load` is left to tell of the document. */
  async function lateWorld() {
    const page = { committed: false, alive: true };
    const world = makeWorld({ committed: vi.fn(() => page.committed) });
    const result = runPreviewWarmup(world.hooks, CFG, () => page.alive);
    await vi.waitFor(() => expect(world.hooks.late).toHaveBeenCalledTimes(1));
    return { ...world, page, result };
  }

  it('a navigation that has not committed in time is late, not over: its document makes it live', async () => {
    const { hooks, fireWake, page, result } = await lateWorld();
    const slept = hooks.sleep.mock.calls.length;
    page.committed = true;
    fireWake();
    await expect(result).resolves.toBe('live');
    expect(hooks.navigate).toHaveBeenCalledTimes(1);
    expect(hooks.sleep).toHaveBeenCalledTimes(slept); // the load told, not a poll
  });

  it('a late load that is not the document leaves it late, and is told once', async () => {
    const { hooks, fireWake, page, result } = await lateWorld();
    const checks = hooks.committed.mock.calls.length;
    fireWake();
    await vi.waitFor(() => expect(hooks.committed).toHaveBeenCalledTimes(checks + 1));
    expect(hooks.late).toHaveBeenCalledTimes(1);
    page.committed = true;
    fireWake();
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
