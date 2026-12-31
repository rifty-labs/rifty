/**
 * Preview warm-up state machine, extracted from PreviewPanel for deterministic
 * unit tests (injected probe/clock/wake). Two phases:
 *  1. PROBE the /preview/<port>/ route until an upstream guest server responds
 *     (`isPreviewUpstreamResponse`) — between probes wait `warmupIntervalMs` OR
 *     an external `wake()` (dev-server announce), whichever first; a wake gives up
 *     the probes out and asks at once. An abort does not reach the server: it renders
 *     every GET it got. So till the deadline a probe out past `probeTimeoutMs` stays
 *     out, the next goes beside it, and the first answer to any counts. The deadline
 *     (its own timer) with NO upstream response is `late('unreachable')`, and the
 *     probes go on: a server is announced once, when it listens, so nothing else tells
 *     that it answers at last. Past it a probe out of time is given up and the next
 *     gets twice as long; after a refusal the wait doubles, up to
 *     PREVIEW_RETRY_CEILING_MS. Till an answer never navigate:
 *     the SW's 503 error page commits like a real document, so the commit phase cannot
 *     arbitrate a dead route (a dead dev server used to show a LIVE preview and measure
 *     as a real boot).
 *  2. NAVIGATE the frame after an upstream response, then confirm the document
 *     committed — checked immediately and on every wake/interval tick. One that
 *     has not by the deadline is `late('error')`, not the end: a slow server's document
 *     still comes, and counts before its `load`, which may never end. Distinct from `unreachable`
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
  /** Resolves after `ms`, or at once when `signal` aborts (the run is over). */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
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

/** Past the deadline, the longest wait between two asks of a port that refuses at once. */
export const PREVIEW_RETRY_CEILING_MS = 5_000;

export async function runPreviewWarmup(
  hooks: PreviewWarmupHooks,
  cfg: PreviewWarmupConfig,
  isAlive: () => boolean,
): Promise<PreviewWarmupResult> {
  const probeDeadline = hooks.now() + cfg.warmupTimeoutMs;
  const WAKE = Symbol('wake');
  const CAP = Symbol('cap');
  const NOTICE = Symbol('notice');
  let late = false;
  let capMs = cfg.probeTimeoutMs;
  let intervalMs = cfg.warmupIntervalMs;
  const ended = new AbortController();
  /** Probes still out, the one awaited included. */
  const out = new Set<AbortController>();
  const giveUp = (): void => {
    for (const probe of out) probe.abort();
    out.clear();
  };
  /** The first answer to any probe of the run. */
  let gotAnswer = false;
  let answer = (): void => {};
  const answered = new Promise<true>((resolve) => {
    answer = () => {
      gotAnswer = true;
      resolve(true);
    };
  });
  let tell = (): void => {};
  const notice = new Promise<typeof NOTICE>((resolve) => {
    tell = () => resolve(NOTICE);
  });
  const noticeTimer = setTimeout(tell, probeDeadline - hooks.now());
  try {
    let live = false;
    while (isAlive() && !live) {
      if (!late && hooks.now() >= probeDeadline) {
        late = true;
        hooks.late('unreachable');
      }
      // ONE wake arm per iteration, shared by the probe race AND the interval
      // sleep below — two arms would leave a gap (probe settled, sleep not yet
      // awaited) where an announce resolves an abandoned promise and is lost.
      const wake = hooks.wake().then(() => WAKE);
      const ac = new AbortController();
      const earlier = gotAnswer || out.size > 0;
      out.add(ac);
      const probe = hooks.probe(ac.signal).then((ok) => {
        out.delete(ac);
        if (ok && !ac.signal.aborted) answer();
        return ok;
      });
      let outOfTime = (): void => {};
      const capped = new Promise<typeof CAP>((resolve) => {
        outOfTime = () => resolve(CAP);
      });
      const cap = setTimeout(outOfTime, capMs);
      let raced: boolean | symbol;
      try {
        for (;;) {
          raced = await Promise.race([
            probe,
            wake,
            capped,
            ...(earlier ? [answered] : []),
            ...(late ? [] : [notice]),
          ]);
          if (raced !== NOTICE || !isAlive()) break;
          late = true;
          hooks.late('unreachable');
        }
      } finally {
        clearTimeout(cap);
      }
      // An announce re-probes at once: a probe hung in the SW ready-wait must not hold it up.
      if (raced === WAKE) giveUp();
      // Past the deadline a silent server must not gather probes without end.
      if (raced === CAP && late) {
        ac.abort();
        capMs *= 2;
      }
      if (!isAlive()) return 'cancelled';
      if (raced === true) break;
      if (raced === WAKE) continue;
      if (raced === false && late)
        intervalMs = Math.max(
          cfg.warmupIntervalMs,
          Math.min(intervalMs * 2, PREVIEW_RETRY_CEILING_MS),
        );
      // The notice ends the wait too: the next turn tells it.
      const waited = await Promise.race([
        hooks.sleep(intervalMs, ended.signal),
        wake,
        ...(gotAnswer || out.size > 0 ? [answered] : []),
        ...(late ? [] : [notice]),
      ]);
      if (waited === WAKE) giveUp();
      live = waited === true;
    }
    if (!isAlive()) return 'cancelled';
    clearTimeout(noticeTimer);
    giveUp();
    // It has answered at last: only its page is late now.
    if (late) hooks.late('error');
    await hooks.navigate();
    const commitDeadline = hooks.now() + cfg.commitTimeoutMs;
    while (isAlive()) {
      if (hooks.committed()) return 'live';
      if (!late && hooks.now() >= commitDeadline) {
        late = true;
        hooks.late('error');
      }
      await Promise.race([hooks.sleep(cfg.commitIntervalMs, ended.signal), hooks.wake()]);
    }
    return 'cancelled';
  } finally {
    clearTimeout(noticeTimer);
    giveUp();
    ended.abort();
  }
}
