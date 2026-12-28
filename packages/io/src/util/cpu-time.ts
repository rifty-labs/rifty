/**
 * What `process.cpuUsage()` returns (ADR-0681): no page reads a CPU clock, so it is the time this
 * thread spends in a program's stretches of work, less what it waits blocked. A stretch goes from
 * where the event loop enters the program (`turn.ts`) to the end of the promise jobs behind it.
 */
import { realmRecord } from '../realm-record.ts';

export interface CpuReading {
  /** Milliseconds. */
  user: number;
  system: number;
}

/** Milliseconds since the event loop started. */
export interface LoopReading {
  /** Between two stretches. */
  idle: number;
  active: number;
}

interface CpuTime extends CpuReading {
  idle: number;
  /** The end of the program's first stretch; 0 in it. */
  loopStart: number;
  /** In a stretch: summed up to here. */
  since: number;
  running: boolean;
  /** Before the first reading only the program's first stretch counts: a turn costs one check. */
  asked: boolean;
  /** The realm's processes so far: a stretch of an earlier one ends in nobody's sum. */
  process: number;
}

// Pure, so a bundle that uses none of this drops it: the published chunk it lies in is a page's too.
const now = /* @__PURE__ */ performance.now.bind(performance);
// Realm-wide, as `turn.ts`: every bundle's copy adds to the one sum.
const KEY = Symbol.for('rifty.io.cpu-time.v1');
const cpu = /* @__PURE__ */ ((): CpuTime => {
  const realm = realmRecord as { [KEY]?: CpuTime };
  if (realm[KEY] !== undefined) return realm[KEY];
  const value = {
    user: 0,
    system: 0,
    idle: 0,
    loopStart: 0,
    since: 0,
    running: false,
    asked: false,
    process: 0,
  };
  Object.defineProperty(realm, KEY, { value });
  return value;
})();

/** Its task runs right behind the microtasks. */
type AfterJobs = (run: () => void) => void;

function sum(field: 'user' | 'system'): void {
  const at = now();
  cpu[field] += at - cpu.since;
  cpu.since = at;
}

/** A process starts; the realm may have run others. */
export function resetCpuTime(): void {
  cpu.user = 0;
  cpu.system = 0;
  cpu.idle = 0;
  cpu.loopStart = 0;
  cpu.running = false;
  cpu.asked = false;
  cpu.process++;
}

/** The program runs from here to the end of the promise jobs. */
export function cpuStretch(afterJobs: AfterJobs): void {
  if (cpu.running) return;
  cpu.running = true;
  const at = now();
  if (cpu.loopStart > 0) cpu.idle += at - cpu.since;
  cpu.since = at;
  const { process } = cpu;
  afterJobs(() => {
    if (cpu.process !== process) return;
    sum('user');
    cpu.loopStart ||= cpu.since;
    cpu.running = false;
  });
}

export const cpuAsked = (): boolean => cpu.asked;

/** `run` blocks this thread: in Node the process sleeps, or (`system`) its kernel works for it. */
export function cpuWaits<T>(system: boolean, run: () => T): T {
  if (!cpu.running) return run();
  sum('user');
  try {
    return run();
  } finally {
    if (system) sum('system');
    else cpu.since = now();
  }
}

export function readCpuTime(afterJobs: AfterJobs): CpuReading {
  cpu.asked = true;
  cpuStretch(afterJobs);
  sum('user');
  return { user: cpu.user, system: cpu.system };
}

/**
 * Undefined: the program's first stretch runs, the loop has not started; or nobody asked before, and
 * the time is summed from here on.
 */
export function readLoopTime(afterJobs: AfterJobs): LoopReading | undefined {
  const { asked } = cpu;
  readCpuTime(afterJobs);
  if (!asked && cpu.loopStart > 0) {
    cpu.idle = 0;
    cpu.loopStart = cpu.since;
    return undefined;
  }
  const { idle, loopStart, since } = cpu;
  return loopStart > 0 ? { idle, active: since - loopStart - idle } : undefined;
}
