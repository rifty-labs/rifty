/** kill(2) over the process table: who a signal reaches, and what it does with no listener. */

import { SIGNALS, type SignalName, deferTask, isSignalName } from '@riftydev/io';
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

/** The mask of a process that must be asked. */
export const ALL_SIGNALS = 0x7fffffff;

/** A signal's bit in a `control:caught-signals` mask. */
export function signalBit(signal: SignalName): number {
  return 1 << (SIGNALS[signal] - 1);
}

export interface SignalTable {
  /** Live processes, a worker_threads thread not among them. */
  processes(): Iterable<ProcessRecord>;
  isLive(record: ProcessRecord): boolean;
  end(record: ProcessRecord, signal: SignalName): void;
}

/** What a signal does to the processes of one table. */
export class SignalDelivery {
  readonly #table: SignalTable;
  /** They end of the signal once the descendants that caught it are gone. */
  readonly #waiting = new Map<
    ProcessRecord,
    { readonly signal: SignalName; readonly caught: readonly ProcessRecord[] }
  >();
  /**
   * The program of this realm's own process is dead to Node, though its realm still hosts its
   * descendants. Whatever runs or starts work for that program asks here.
   */
  guestDead = false;
  readonly #atGuestDeath = new Set<() => void>();

  constructor(table: SignalTable) {
    this.#table = table;
  }

  guestDied(): void {
    this.guestDead = true;
    for (const run of [...this.#atGuestDeath]) run();
    this.#atGuestDeath.clear();
  }

  /** Returns its cancel. */
  atGuestDeath(run: () => void): () => void {
    this.#atGuestDeath.add(run);
    return () => {
      this.#atGuestDeath.delete(run);
    };
  }

  /** `pid`, which this realm runs, died of a signal its descendants still handle. */
  isDying(pid: number): boolean {
    return [...this.#table.processes()].some((of) => of.pid === pid && of.dyingOf !== undefined);
  }

  /** Dead of a signal with descendants that live on: its program's end is not its record's. */
  isWaiting(record: ProcessRecord): boolean {
    return record.dyingOf !== undefined && this.#descendants(record).length > 1;
  }

  /** The guest's listener runs, or the default action does: ignore, or end. */
  one(record: ProcessRecord, signal: SignalName): boolean {
    if (!this.#table.isLive(record)) return false;
    // Ending already, as a process not reaped yet: the signal is sent, nothing is left to run it.
    if (record.terminationRequested && signal !== 'SIGKILL') return true;
    // The same when it dies of it below: npm and concurrently pass the terminal's signal on.
    if (record.dyingOf === signal) return true;
    // Its physical owner decides: a no-COI child's is past reach of a hard end from here.
    if (record.remoteOwnerPid !== undefined) return record.catchSignal?.(signal) === true;
    if (!deliver(record, signal) && !IGNORED.has(signal)) this.#table.end(record, signal);
    return true;
  }

  /** It died of `signal`: its program stops where it runs, its record goes on for its descendants. */
  dying(record: ProcessRecord, signal: SignalName): void {
    record.dyingOf = signal;
    record.announceDying?.(signal);
  }

  /**
   * The terminal's signal: `root` and its descendants each get it. Ending a process ends its
   * descendants, so one with no listener waits for those that have one, as npm and sh wait for
   * their child. SIGQUIT waits for none: it is the key for what no longer answers.
   */
  tree(root: ProcessRecord, signal: SignalName): boolean {
    if (!this.#table.isLive(root)) return false;
    // A parent first: it must not see, and answer, the end of a child that dies with it.
    const members = this.#descendants(root)
      .filter((record) => !record.terminationRequested)
      .reverse();
    const caught = new Set(members.filter((record) => catches(record, signal)));
    if (!IGNORED.has(signal)) {
      for (const record of members) {
        if (caught.has(record) || record.terminationRequested || !this.#table.isLive(record))
          continue;
        const below = this.#descendants(record).slice(0, -1);
        // Also when it ends at once: it must not outlive a child by a moment and answer its end.
        if (below.length > 0) this.dying(record, signal);
        const waitsFor = signal === 'SIGQUIT' ? [] : below.filter((child) => caught.has(child));
        if (waitsFor.length > 0) this.#waiting.set(record, { signal, caught: waitsFor });
        else this.#table.end(record, signal);
      }
    }
    // After the word that a parent is dying: a listener may pass the signal on to it.
    for (const record of caught) this.one(record, signal);
    return true;
  }

  /** A process left the table: the last one a parent waited for may be gone. */
  retired(record: ProcessRecord): void {
    this.#waiting.delete(record);
    if (this.#waiting.size === 0) return;
    // After the exit's own listeners.
    deferTask(() => {
      for (const [parent, { signal, caught }] of [...this.#waiting]) {
        if (caught.some((child) => this.#table.isLive(child))) continue;
        this.#waiting.delete(parent);
        this.#table.end(parent, signal);
      }
    });
  }

  /** `root` last, each process after its descendants. */
  #descendants(root: ProcessRecord): ProcessRecord[] {
    const all = [...this.#table.processes()];
    const visit = (parent: ProcessRecord): ProcessRecord[] => [
      ...all.filter((record) => record.treeParentPid === parent.pid).flatMap(visit),
      parent,
    ];
    return visit(root);
  }
}

function catches(record: ProcessRecord, signal: SignalName): boolean {
  if (signal === 'SIGKILL' || record.catchSignal === undefined) return false;
  return ((record.caughtSignals ?? ALL_SIGNALS) & signalBit(signal)) !== 0;
}

function deliver(record: ProcessRecord, signal: SignalName): boolean {
  return catches(record, signal) && record.catchSignal?.(signal) === true;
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
