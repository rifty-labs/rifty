/** `process.kill` (Node 24.16.0 `lib/internal/process/per_thread.js` `kill`) over the kernel's table. */

import {
  NotImplementedError,
  SIGNALS,
  type SignalName,
  isSignalName,
  signalName,
  signalNames,
} from '@riftydev/io';
import { asyncContext, runInFrame } from '@riftydev/io/internal';
import type { IpcFrame, SignalOutcome } from '@riftydev/kernel';
import { assertGuestAlive, isIgnoredByDefault, signalBit } from '@riftydev/kernel/internal';
import { afterJobs, readByLoop } from '../internal/event-loop-keepalive.ts';
import { invalidArgType } from '../internal/node-received.ts';
import { endCoverage } from '../module-loader/coverage-edits.ts';
import { inspect } from '../repl/inspect.ts';
import { afterDueTimers, setTimeout } from './timers.ts';

export interface KillHost {
  /** This process's pid; `null` in a worker thread, whose signals are its process's. */
  readonly ownPid: () => number | null;
  /** Signal this process itself. */
  raise(signal: SignalName): void;
  /** kill(2) at the kernel; `null` is signal 0. */
  send(pid: number, signal: SignalName | null): SignalOutcome;
}

const ERRNO = { EPERM: -1, ESRCH: -3, EINVAL: -22 } as const;
const LAST_SIGNAL = 64;
/** They stop a process until SIGCONT; a Worker cannot be stopped. */
const STOPS: ReadonlySet<SignalName> = new Set<SignalName>([
  'SIGSTOP',
  'SIGTSTP',
  'SIGTTIN',
  'SIGTTOU',
]);

function errno(code: keyof typeof ERRNO, syscall: string): Error {
  return Object.assign(new Error(`${syscall} ${code}`), { errno: ERRNO[code], code, syscall });
}

export function unknownSignal(signal: unknown): TypeError {
  const value = typeof signal === 'string' ? signal : inspect(signal);
  return Object.assign(new TypeError(`Unknown signal: ${value}`), { code: 'ERR_UNKNOWN_SIGNAL' });
}

/** The name rifty delivers `number` by; one it cannot deliver throws by name. */
export function deliverableSignal(number: number, feature: string): SignalName {
  const name = signalName(number);
  if (name === undefined || STOPS.has(name)) {
    throw new NotImplementedError(
      `${feature}.${name ?? `signal-${String(number)}`}`,
      name === undefined ? 'real-time signals' : 'a stopped process',
    );
  }
  return name;
}

export function createKill(host: KillHost): (pid: number, signal?: string | number | null) => true {
  const check = (pid: number, signal: SignalName | null): void => {
    const outcome = pid === host.ownPid() && signal === null ? 'ok' : host.send(pid, signal);
    if (outcome !== 'ok') throw errno(outcome, 'kill');
  };
  return function kill(pid, sig): true {
    assertGuestAlive();
    const target = pid | 0;
    // biome-ignore lint/suspicious/noDoubleEquals: Node's own check: '12' is a pid.
    if (pid != target) throw invalidArgType('"pid" argument', 'of type number', pid);
    let number: number;
    if (sig === ((sig as number) | 0)) number = sig as number;
    else {
      const name = sig || 'SIGTERM';
      if (!isSignalName(name)) throw unknownSignal(name);
      number = SIGNALS[name];
    }
    if (number < 0 || number > LAST_SIGNAL) throw errno('EINVAL', 'kill');
    if (target <= 0) {
      // A group whose leader is gone is gone: rifty ends a process with its descendants.
      if (target < 0) check(-target, null);
      throw new NotImplementedError('process.kill.group', `no process groups (pid ${target})`);
    }
    if (number === 0) check(target, null);
    else {
      if (signalName(number) === undefined) check(target, null);
      const signal = deliverableSignal(number, 'process.kill');
      if (target === host.ownPid()) host.raise(signal);
      else check(target, signal);
    }
    return true;
  };
}

interface SignalEmitter {
  emit(event: string, ...args: unknown[]): boolean;
  listenerCount(event: string): number;
}

/** A listener under any name of a signal catches it, and hears that name. */
export function catches(process: SignalEmitter, signal: SignalName): boolean {
  return signalNames(signal).some((name) => process.listenerCount(name) > 0);
}

/** `frames`: the async context of each name's listeners. */
export function emitSignal(
  process: SignalEmitter,
  signal: SignalName,
  frames?: ReadonlyMap<SignalName, object | null>,
): void {
  for (const name of signalNames(signal))
    runInFrame(frames?.get(name) ?? null, process.emit, process, [name, name, SIGNALS[name]]);
}

/**
 * Node's stopped loop brings an exiting process nothing; a descendant's signal or kill still passes.
 * One dead of a signal is not `exiting` here: it passes the terminal's size on to its children.
 */
export function admittedFrame(frame: IpcFrame, exiting: boolean): IpcFrame | null {
  const forDescendant =
    frame.kind === 'control:kill-tree' ||
    (frame.kind === 'control:signal' && frame.pid !== undefined);
  return exiting && !forDescendant ? null : frame;
}

export interface ProcessSignalsHost {
  readonly process: SignalEmitter & {
    readonly pid: number;
    on(event: string, listener: (event: unknown) => void): unknown;
  };
  /** Known once the process is seeded. */
  isThread(): boolean;
  /** The realm that ends this process answers its sync requests. */
  hosted(): boolean;
  /** False when no kernel runs this process. */
  post(frame: IpcFrame): boolean;
  /** The kernel learns what the listeners take before the program runs on. */
  caught(mask: number): void;
  table(): {
    signal(pid: number, signal: SignalName | null): SignalOutcome;
    signalHosted(pid: number, signal: SignalName, dying?: true): void;
  };
  /** Nothing more runs after a signal that ends this process, where its thread can be held. */
  park(): void;
  /** Unwinds the program as `process.exit` does; the status counts only where no kernel runs it. */
  end(status: number): void;
}

const groupRaise = new WeakMap<object, (signal: SignalName, afterListener: () => void) => void>();

/**
 * A terminal's key to `process`, whose group hears it in `afterListener`. Invariant: what a child
 * makes of the key is not seen by its parent before the parent's listener has run, with all it
 * queued that waits for no real time (promise jobs, ticks, immediates, 0 ms timers), and a
 * rejection they left is reported. In Node a death takes time and comes as an event of the loop of
 * its own; here a child is gone at once, so `afterListener` waits a timer behind them, then
 * `afterJobs`. Not called where the process ends first.
 */
export function raiseGroupSignal(
  process: object,
  signal: SignalName,
  afterListener: () => void,
): void {
  const raise = groupRaise.get(process);
  if (raise === undefined) throw new TypeError('raiseGroupSignal: not a NodeProcess');
  raise(signal, afterListener);
}

/** A NodeProcess's signals: what it sends, what its listeners take, the default action. */
export class ProcessSignals {
  readonly #host: ProcessSignalsHost;
  /** Node's signal handle calls back in the store its first listener was added in. */
  readonly #frames = new Map<SignalName, object | null>();
  readonly kill: ReturnType<typeof createKill>;
  /** Node's `process.abort`: no listener hears it, `SIGIOT`'s neither. */
  readonly abort = (): void => {
    assertGuestAlive();
    if (this.#host.isThread())
      throw Object.assign(new TypeError('process.abort() is not supported in workers'), {
        code: 'ERR_WORKER_UNSUPPORTED_OPERATION',
      });
    endCoverage(this.#host.process, false);
    this.#host.caught(0); // Else the kernel hands the signal back, to a realm that is parked.
    this.#defaultAction('SIGABRT');
  };

  constructor(host: ProcessSignalsHost) {
    this.#host = host;
    groupRaise.set(host.process, (signal, afterListener) => this.#raise(signal, afterListener));
    this.kill = createKill({
      ownPid: () => (host.isThread() ? null : host.process.pid),
      raise: (signal) => this.#raise(signal),
      send: (pid, signal) => host.table().signal(pid, signal),
    });
  }

  /** `pid`: a descendant whose Worker this realm hosts; `dying`: this process too. */
  receive(signal: SignalName, pid?: number, dying?: true): void {
    if (pid !== undefined) this.#host.table().signalHosted(pid, signal, dying);
    else {
      const emit = (): void => this.#emit(signal);
      // Kept by an idle loop that goes on: Node's poll reads it after the timers due by then.
      readByLoop(emit, () => afterDueTimers(emit));
    }
  }

  /** Caught when sent, as in Node: nothing happens if its last listener has gone since. */
  #emit(signal: SignalName): void {
    emitSignal(this.#host.process, signal, this.#frames);
  }

  /** Node's `startListeningIfSignal` / `stopListeningIfSignal`: tells the kernel what is caught. */
  watchListeners(): void {
    const { process } = this.#host;
    let caught = 0;
    const publish = (mask: number): void => {
      if (mask === caught) return;
      caught = mask;
      this.#host.caught(mask);
    };
    process.on('newListener', (event) => {
      if (!isSignalName(event)) return;
      if (event === 'SIGKILL' || event === 'SIGSTOP') throw errno('EINVAL', 'uv_signal_start');
      if (process.listenerCount(event) === 0) this.#frames.set(event, asyncContext.c);
      publish(caught | signalBit(event));
    });
    process.on('removeListener', (event) => {
      if (isSignalName(event) && !catches(process, event)) publish(caught & ~signalBit(event));
    });
  }

  #raise(signal: SignalName, afterListener?: () => void): void {
    if (!catches(this.#host.process, signal)) {
      // Node writes at its own `kill` of itself, and not at `abort`.
      if (!isIgnoredByDefault(signal)) endCoverage(this.#host.process);
      this.#defaultAction(signal);
      return;
    }
    // As Node's, it waits for the event loop, and the loop does not wait for it.
    setTimeout(() => {
      try {
        this.#emit(signal);
      } finally {
        if (afterListener) setTimeout(() => afterJobs(afterListener), 0).unref();
      }
    }, 0).unref();
  }

  #defaultAction(signal: SignalName): void {
    if (isIgnoredByDefault(signal)) return;
    const { process, hosted, post, table } = this.#host;
    // Its parent may be blocked: the realm that ends it is asked, where one answers.
    const sent = hosted() && table().signal(process.pid, signal) === 'ok';
    if (sent || post({ kind: 'control:self-signal', signal })) this.#host.park();
    // The status a shell gives: no-COI `node` runs in its host's realm and ends with it.
    this.#host.end(128 + SIGNALS[signal]);
  }
}
