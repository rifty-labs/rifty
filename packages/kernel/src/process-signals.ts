/** kill(2) over the process table: who a signal reaches, and what it does with no listener. */

import { SIGNALS, type SignalName, isSignalName } from '@riftydev/io';
import type { ProcessRecord } from './process-record.ts';

/** kill(2)'s answer. A signal of `null` is signal 0: the check alone. */
export type SignalOutcome = 'ok' | 'ESRCH' | 'EPERM';

/**
 * What a listener-less Node process survives: Linux's own ignored signals, SIGPIPE and SIGXFSZ
 * (Node ignores them at start) and SIGUSR1 (Node starts its inspector; rifty has none).
 */
const IGNORED: ReadonlySet<SignalName> = new Set<SignalName>([
  'SIGCHLD',
  'SIGURG',
  'SIGWINCH',
  'SIGCONT',
  'SIGPIPE',
  'SIGXFSZ',
  'SIGUSR1',
]);

export function isIgnoredByDefault(signal: SignalName): boolean {
  return IGNORED.has(signal);
}

/** A signal's bit in a `control:caught-signals` mask. */
export function signalBit(signal: SignalName): number {
  return 1 << (SIGNALS[signal] - 1);
}

/** The guest's listener runs, or the default action does: ignore, or `end`. */
export function deliverSignal(
  record: ProcessRecord,
  signal: SignalName,
  end: (signal: SignalName) => void,
): void {
  if (signal !== 'SIGKILL' && record.catchSignal?.(signal)) return;
  if (!IGNORED.has(signal)) end(signal);
}

export function decodeSignal(value: unknown, owner: string): SignalName {
  if (!isSignalName(value)) throw new TypeError(`${owner} must name a signal`);
  return value;
}

const PID_EPOCH = Date.UTC(2026, 0, 1);
const PID_TICK_MS = 100;
/** A pid is an int32 (`process.kill` refuses others); 1 is the host's. */
export const FIRST_PID = 2;
const PID_COUNT = 2 ** 31 - FIRST_PID;

/**
 * Where a process table opened at `now` starts counting, so that a pid stored by an earlier
 * session (a lock, a pidfile) names no process of this one: both count up, and the clock moves
 * ten pids a second, more than a session starts on average (ADR-0634).
 */
export function firstPidAt(now: number): number {
  const ticks = Math.floor((now - PID_EPOCH) / PID_TICK_MS) % PID_COUNT;
  return FIRST_PID + (ticks < 0 ? ticks + PID_COUNT : ticks);
}

export function pidAfter(pid: number): number {
  return pid + 1 < FIRST_PID + PID_COUNT ? pid + 1 : FIRST_PID;
}
