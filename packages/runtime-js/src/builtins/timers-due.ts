/** Node timers: what waits for the timers due at a moment, as Node's loop runs those, then polls. */
import { deferTask } from '@riftydev/io';

interface ArmedTimer {
  _idleStart: number | null;
  _idleTimeout: number;
}

/** `armed`: a process's armed timers; `now`: Node's loop clock (ms). */
export function createDueReads(armed: ReadonlySet<ArmedTimer>, now: () => number) {
  let waiting: { readonly time: number; readonly reads: (() => void)[] } | null = null;
  /** Timer callbacks running: what waits comes after one's turn closed (its ticks ran). */
  let running = 0;
  /** When the last callback started: the timers due then are its phase's. */
  let phase = 0;
  let next: { readonly timers: ReadonlySet<ArmedTimer>; readonly run: () => void } | null = null;
  /** Node's timers phase is on: `timers`, a process's, still has one that was due in it. */
  const left = (timers: ReadonlySet<ArmedTimer>): boolean => {
    for (const timer of timers) if (timer._idleStart! + timer._idleTimeout <= phase) return true;
    return false;
  };
  const settle = (): void => {
    if (running > 0) return;
    if (next !== null && !left(next.timers)) {
      const { run } = next;
      next = null;
      run();
    }
    if (waiting === null) return;
    const { time, reads } = waiting;
    for (const timer of armed) if (timer._idleStart! + timer._idleTimeout <= time) return;
    waiting = null;
    // Each a turn of its own: a listener's throw is not the timer's.
    for (const read of reads) deferTask(read);
  };
  return {
    /** `read` once the timers due now have run; in a turn of its own at once if none is. */
    after(read: () => void): void {
      waiting ??= { time: now(), reads: [] };
      waiting.reads.push(read);
      settle();
    },
    /** A timer left `armed`. */
    settle,
    /** A timer fires: `ran` once its callback and its turn are done. */
    enter(): void {
      running++;
      phase = now();
    },
    /** `run`, always the same, once Node's timers phase is over: now, but for a timer of `timers` left in it. */
    afterPhase(timers: ReadonlySet<ArmedTimer>, run: () => void): void {
      if (left(timers)) next ??= { timers, run };
      else run();
    },
    ran(): void {
      running--;
      settle();
    },
  };
}
