/** kill(2) over the process table: who a signal reaches, and what it does with no listener. */

import { SIGNALS, type SignalName, deferTask, isSignalName } from '@riftydev/io';
import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import type { ProcessRecord } from './process-record.ts';
import { isGuestDead, isRealmProcess } from './shared-globals.ts';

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
  send(pid: number, signal: SignalName): SignalOutcome;
  /** Its worker_threads threads, which die with it. */
  threads(record: ProcessRecord): Iterable<ProcessRecord>;
  /** The process, or the thread of one, that asks on its ring. */
  caller(context: SyncRpcCallerContext): ProcessRecord | undefined;
}

/** What a signal does to the processes of one table. */
export class SignalDelivery {
  readonly #table: SignalTable;
  /** They end of the signal once the descendants that caught it are gone. */
  readonly #waiting = new Map<
    ProcessRecord,
    { readonly signal: SignalName; readonly caught: readonly ProcessRecord[] }
  >();

  constructor(table: SignalTable) {
    this.#table = table;
  }

  /** `pid`, which this realm runs, died of a signal its descendants still handle. */
  isDying(pid: number): boolean {
    if (isRealmProcess(pid)) return isGuestDead();
    return [...this.#table.processes()].some((of) => of.pid === pid && of.dyingOf !== undefined);
  }

  /**
   * Dead of a signal with descendants that live on: its program's end is not its record's. One that
   * died alone ends with its program, which reads its children's output to the end.
   */
  isWaiting(record: ProcessRecord): boolean {
    if (record.dyingOf === undefined || record.handle?.signalCode) return false;
    return this.#descendants(record).length > 1;
  }

  /** The guest's listener runs, or the default action does: ignore, or end. */
  one(record: ProcessRecord, signal: SignalName): boolean {
    if (!this.#table.isLive(record)) return false;
    // Ending already, as a process not reaped yet: the signal is sent, nothing is left to run it.
    if (record.terminationRequested && signal !== 'SIGKILL') return true;
    // The same when it is dead and waits below: npm and concurrently pass the terminal's signal on, a
    // supervisor sends its own. A hard end is `kill`.
    if (record.dyingOf !== undefined) return true;
    // Its physical owner decides: a no-COI child's is past reach of a hard end from here.
    if (record.remoteOwnerPid !== undefined && !record.hosted)
      return record.catchSignal?.(signal) === true;
    if (record.replacedBy !== undefined) {
      if (this.#table.send(record.replacedBy, signal) === 'ok') return true;
      // Its program is gone. A `sh` file's Worker then ends itself by the signal that one died of.
      if (record.physicalRoute === undefined) return false;
    }
    if (deliver(record, signal) || IGNORED.has(signal)) return true;
    if (record.dieAlone && this.#descendants(record).length > 1) this.#alone(record, signal);
    else this.#table.end(record, signal);
    return true;
  }

  /** What it stands for since `exec` dies with it. */
  #alone(record: ProcessRecord, signal: SignalName): void {
    this.dying(record, signal);
    record.dieAlone?.(signal);
    for (const of of [...this.#table.processes()])
      if (of.replacedBy === record.pid) this.#alone(of, signal);
  }

  /** It died of `signal`, unless it had died of another: its program stops where it runs, its record goes on for its descendants. */
  dying(record: ProcessRecord, signal: SignalName): void {
    record.dyingOf ??= signal;
    // A command of this realm with no children just ends, at the next word: stopped by this one, it
    // would be gone before its parent hears the signal.
    if (record.handle?.kind === 'same-realm' && !this.isWaiting(record)) return;
    for (const of of [record, ...this.#table.threads(record)]) of.announceDying?.(record.dyingOf);
  }

  /**
   * The terminal's signal: `root` and its descendants each get it. Ending a process ends its
   * descendants, so one with no listener waits for those that have one, as npm and sh wait for
   * their child. SIGQUIT waits for none: it is the key for what no longer answers. One that `exec`
   * replaced is its program, below it, and ends as that does; so does a `timeout` by what it catches.
   */
  tree(root: ProcessRecord, signal: SignalName): boolean {
    if (!this.#table.isLive(root)) return false;
    const members = this.#descendants(root)
      .filter((record) => !record.terminationRequested && !isProgram(record, signal))
      .reverse();
    const caught = new Set(members.filter((record) => catches(record, signal)));
    const ends = IGNORED.has(signal) ? [] : members.filter((record) => !caught.has(record));
    // All hear it before any is seen to end: a parent must not answer the end of a child that dies
    // with it, nor a supervisor take it for a crash. The dead first: a listener may signal them too.
    for (const record of ends) this.dying(record, signal);
    for (const record of caught) this.one(record, signal);
    for (const record of ends) {
      if (record.terminationRequested || !this.#table.isLive(record)) continue;
      const below = signal === 'SIGQUIT' ? [] : this.#descendants(record).slice(0, -1);
      const waitsFor = below.filter((child) => caught.has(child));
      if (waitsFor.length > 0) this.#waiting.set(record, { signal, caught: waitsFor });
      else this.#table.end(record, signal);
    }
    return true;
  }

  /** A process left the table: the last one a parent waited for may be gone. */
  retired(record: ProcessRecord): void {
    this.#waiting.delete(record);
    // After the exit's own listeners.
    if (this.#waiting.size > 0) deferTask(() => this.#endWaiting());
  }

  /** `caller` blocks on a child whose output passes through it; the returned call: all of it has. */
  relayedBy(caller: SyncRpcCallerContext): () => void {
    const record = this.#table.caller(caller);
    if (record) record.relays = true;
    return () => {
      if (record) record.relays = false;
      this.#endWaiting();
    };
  }

  #endWaiting(): void {
    for (const [parent, { signal, caught }] of [...this.#waiting]) {
      const relays = this.#descendants(parent)
        .flatMap((record) => [record, ...this.#table.threads(record)])
        .some((record) => record.relays);
      if (relays || caught.some((child) => this.#table.isLive(child))) continue;
      this.#waiting.delete(parent);
      this.#table.end(parent, signal);
    }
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

/** GNU's `timeout` catches these and passes them on; of others it dies alone. */
const TIMEOUT_CATCHES = new Set<SignalName>(['SIGTERM', 'SIGHUP', 'SIGINT', 'SIGQUIT']);

/** `exec` gave its place away: what the group gets is its program's. */
function isProgram({ replacedBy, stays }: ProcessRecord, signal: SignalName): boolean {
  return replacedBy !== undefined && (!stays || TIMEOUT_CATCHES.has(signal));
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
