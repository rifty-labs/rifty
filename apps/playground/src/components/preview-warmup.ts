/**
 * Preview warm-up state machine, extracted from PreviewPanel for deterministic
 * unit tests (injected probe/clock/wake). Two phases:
 *  1. PROBE the /preview/<port>/ route until an upstream guest server responds
 *     (`isPreviewUpstreamResponse`) — between probes wait `warmupIntervalMs` OR
 *     an external `wake()` (dev-server announce), whichever first. A probe
 *     launched before the preview bridge is wired can hang in the SW ready-wait
 *     up to its cap; waking on the announce re-probes immediately instead of
 *     paying that cap + interval. A deadline with NO upstream response is
 *     `late('unreachable')`, and the probes go on: a server is announced once, when it
 *     listens, so nothing else tells that it answers at last. Till then never navigate:
 *     the SW's 503 error page commits like a real document, so the commit phase cannot
 *     arbitrate a dead route (a dead dev server used to show a LIVE preview and measure
 *     as a real boot).
 *  2. NAVIGATE the frame after an upstream response, then confirm the document
 *     committed — checked immediately and on every wake/interval tick. One that
 *     has not by the deadline is `late('error')`, not the end: a slow server's document
 *     still comes, and the frame's `load` (a wake) tells of it. Distinct from `unreachable`
 *     so the UI never claims "the route responds" without an observed upstream response.
 */
export interface PreviewWarmupHooks {
  /** One GET probe of the preview route; resolves true on any real upstream
   * guest HTTP response (`isPreviewUpstreamResponse`), false on transport
   * errors or fetch rejection (never throws — the caller's wrapper owns that). */
  readonly probe: (signal: AbortSignal) => Promise<boolean>;
  /** Remount the iframe and start navigation to the preview URL. */
  readonly navigate: () => Promise<void>;
  /** Did the iframe commit a document at the preview URL? */
  readonly committed: () => boolean;
  /** The wait is over its limit and goes on; `error` also follows a late answer at once. */
  readonly late: (phase: PreviewLatePhase) => void;
  /** Arm a one-shot external readiness signal; a fresh promise per call. */
  readonly wake: () => Promise<void>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
}

export interface PreviewWarmupConfig {
  readonly warmupTimeoutMs: number;
  readonly warmupIntervalMs: number;
  readonly probeTimeoutMs: number;
  readonly commitTimeoutMs: number;
  readonly commitIntervalMs: number;
}

/** No upstream response in `warmupTimeoutMs`, or no committed document in `commitTimeoutMs`. */
export type PreviewLatePhase = 'unreachable' | 'error';

export type PreviewWarmupResult = 'live' | 'cancelled';

export async function runPreviewWarmup(
  hooks: PreviewWarmupHooks,
  cfg: PreviewWarmupConfig,
  isAlive: () => boolean,
): Promise<PreviewWarmupResult> {
  const probeDeadline = hooks.now() + cfg.warmupTimeoutMs;
  const WAKE = Symbol('wake');
  let late = false;
  let capMs = cfg.probeTimeoutMs;
  while (isAlive()) {
    if (!late && hooks.now() >= probeDeadline) {
      late = true;
      hooks.late('unreachable');
    }
    // An abort does not reach the server: it answers a probe given up too. So one that takes longer
    // than the cap gets its time, and one that is silent does not gather probes without end.
    if (late) capMs *= 2;
    // ONE wake arm per iteration, shared by the probe race AND the interval
    // sleep below — two arms would leave a gap (probe settled, sleep not yet
    // awaited) where an announce resolves an abandoned promise and is lost.
    const wake = hooks.wake().then(() => WAKE);
    const ac = new AbortController();
    const cap = setTimeout(() => ac.abort(), capMs);
    let raced: boolean | symbol;
    try {
      // A probe hung in the SW ready-wait must not make the announce wait out
      // probeTimeoutMs — the wake aborts it and re-probes immediately.
      raced = await Promise.race([hooks.probe(ac.signal), wake]);
    } finally {
      clearTimeout(cap);
    }
    if (raced === WAKE) ac.abort();
    if (!isAlive()) return 'cancelled';
    if (raced === true) break;
    if (raced === WAKE) continue;
    await Promise.race([hooks.sleep(cfg.warmupIntervalMs), wake]);
  }
  if (!isAlive()) return 'cancelled';
  // It has answered at last: only its page is late now.
  if (late) hooks.late('error');
  await hooks.navigate();
  const commitDeadline = hooks.now() + cfg.commitTimeoutMs;
  while (isAlive()) {
    if (hooks.committed()) return 'live';
    if (hooks.now() >= commitDeadline) break;
    await Promise.race([hooks.sleep(cfg.commitIntervalMs), hooks.wake()]);
  }
  if (isAlive()) hooks.late('error');
  while (isAlive()) {
    await hooks.wake();
    if (isAlive() && hooks.committed()) return 'live';
  }
  return 'cancelled';
}
