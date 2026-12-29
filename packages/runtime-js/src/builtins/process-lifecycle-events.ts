/**
 * Node process lifecycle (ADR-0445): uncaught errors/unhandled rejections reach the active process's
 * listeners before any terminal path. Another bundle reaches the state via the `Symbol.for` slot.
 */
import { NotImplementedError, primordials, setProcessEndingProbe } from '@riftydev/io';
import { closeTurn, notePromise, openTurn } from '@riftydev/io/internal';
import { assertGuestAlive, isGuestDead } from '@riftydev/kernel/internal';
import { groupHooks } from '../internal/group-hooks.ts';
import { latePosts } from '../internal/message-port-link.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { defineData } from '../internal/primordial-error.ts';
import { callNoting, keepThrow } from '../internal/throw-place.ts';
import { endCoverage } from '../module-loader/coverage-edits.ts';
import { endUnsettledEntry } from './entry-unsettled-await.ts';
import { formatFatalReport } from './fatal-report.ts';
import { completeSubmittedIo } from './fs-io-submitted.ts';
import { readActiveNodeProcess, sameRealmCallbacks } from './process-bootstrap-identity.ts';
import {
  RIFTY_PROCESS_EXIT,
  type RiftyProcessExitSignal,
  isRiftyProcessExit,
  toUint8ExitCode,
} from './process-exit-code.ts';
import { callReallyExit } from './process-really-exit.ts';
import { type UncaughtHooks, defineUncaughtCapture } from './process-uncaught-capture.ts';
import {
  UnhandledPromiseRejection,
  isErrorLike,
  noSideEffectsToString,
  warnOfRejection,
} from './rejection-reason-text.ts';

export { isRiftyProcessExit, type RiftyProcessExitSignal };

const NODE_PROCESS_LIFECYCLE = Symbol.for('rifty.runtime-js.process-lifecycle.v1');

export type UncaughtOrigin = 'uncaughtException' | 'unhandledRejection';
/**
 * `handled`: a listener took it. `unhandled`: no listener; the fatal `'exit'` ran
 * for `error`. `exited`: an `exit()`/exit-7 terminal owns it.
 */
export type LifecycleDispatch =
  | { readonly kind: 'handled' | 'no-process' }
  | { readonly kind: 'unhandled'; readonly error: unknown }
  | { readonly kind: 'exited'; readonly signal: RiftyProcessExitSignal };

const HANDLED = { kind: 'handled' } as const;
const NO_PROCESS = { kind: 'no-process' } as const;

interface LifecycleEmitter {
  exitCode?: unknown;
  emit(event: string, ...args: unknown[]): boolean;
}

export interface NodeProcessExitHost {
  readonly process: LifecycleEmitter;
  readExitCode(): number | undefined;
  writeExitCode(value: unknown): void;
  writeStderr(text: string): void;
  /**
   * Request the kernel exit for `signal` (eval-owned or control port; the port sends once).
   * `explicit`: Node's `exit()`; `fatal`: an uncaught error. Nothing queued runs after either in
   * Node — a host that can, does not return.
   */
  requestExit(signal: RiftyProcessExitSignal, explicit: boolean, fatal: boolean): void;
  /** A control port can carry the exit; without one only the drain ends the process. */
  hasExitControl(): boolean;
  sealsExplicitExit(): boolean;
  explicitExitSent(): boolean;
  /** A worker thread's: posts its fatal error to the parent's `'error'` (Node prints nothing). */
  fatalToParent?(): ((error: unknown) => void) | null;
}

/**
 * `exiting` belongs to rifty. Guests may write Node's `_exiting`, read through the property by
 * `exit()`, the fatal handler and `nextTick`. Only a terminal ends a control-port process. A
 * drain-only host stops at its first fatal. Natural and fatal exit join the pool around 'exit'. A
 * nested exit wins.
 * - `exitThrew`: an `exit()` whose `'exit'` listener threw has not ended the process (Node never
 *   reaches `reallyExit`); `takeExitSignal` re-ends it when rifty takes that very value for its exit
 *   signal (backlog/runtime-js/forgeable-process-exit-brand). No guest value is read for either.
 * - `afterReport`: the status is read after the report, whose `prepareStackTrace` hook may set it.
 */
export class NodeProcessExit {
  readonly #host: NodeProcessExitHost;
  #exiting = false;
  #nodeExiting = false;
  /** The first requested terminal: after it the process is gone for Node. */
  #terminal: RiftyProcessExitSignal | null = null;
  /** `exitCode` as the fatal `'exit'` listeners left it; null before `beginFatal`. */
  #fatalExitCode: { readonly value: number | undefined } | null = null;
  /** The value an `exit()`'s throwing `'exit'` listener threw (`takeExitSignal`). */
  #exitThrew: { readonly error: unknown } | null = null;
  #reallyExits = 0;
  readonly uncaught: UncaughtHooks = { capture: null, domains: null };
  /** Told once the process has ended: an error, an `exit()`, a signal; one invocation's (`reset`). */
  onEnd: (() => void) | null = null;
  /**
   * No program runs, so nothing is ending: what the page or an ended program left behind ends nothing,
   * as in Node's REPL, and the realm's own work (the shell's) has its timers, immediates and ticks.
   */
  #idle = false;

  constructor(host: NodeProcessExitHost) {
    this.#host = host;
  }

  get exiting(): boolean {
    // A signal's default action ends in `reallyExit` alone: a terminal without `exit()`.
    return !this.#idle && (this.#exiting || this.#terminal !== null || isGuestDead());
  }

  get fatalStatus(): number | null {
    return this.#fatalExitCode === null ? null : (this.#fatalExitCode.value ?? 1);
  }

  get nodeExiting(): boolean {
    return this.#nodeExiting || this.#terminal !== null;
  }

  set nodeExiting(value: unknown) {
    this.#nodeExiting = !!value;
  }

  #claimNodeExiting(): boolean {
    const process = this.#host.process as unknown as Record<string, unknown>;
    if (process._exiting) return false;
    process._exiting = true;
    return true;
  }

  /** The first requested terminal; null while the process lives. */
  get terminal(): RiftyProcessExitSignal | null {
    return this.#terminal;
  }

  get hasExitControl(): boolean {
    return this.#host.hasExitControl();
  }

  get alreadyDead(): boolean {
    if (isGuestDead()) return true;
    return this.#host.explicitExitSent() || (this.fatalStatus !== null && !this.hasExitControl);
  }

  /** Node `per_thread.js` `exit()`: a guest `reallyExit` that never ends it calls the end off. */
  exit(hasCode: boolean, code: unknown): undefined {
    assertGuestAlive();
    if (latePosts.unsent > 0)
      throw new NotImplementedError(
        'worker_threads.receiveMessageOnPort.post',
        'a port it read has a message to send, which goes once the thread returns to its event loop: process.exit would lose it',
      );
    if (hasCode) this.#host.writeExitCode(code);
    const wasExiting = this.#exiting;
    this.#exiting = true;
    if (this.#claimNodeExiting()) {
      try {
        this.#host.process.emit('exit', this.#host.readExitCode() ?? 0);
      } catch (error) {
        // Unless the listener ended it otherwise (a nested `exit()`, a fatal it reported).
        if (this.#terminal === null && this.#fatalExitCode === null) {
          this.#exiting = wasExiting;
          this.#exitThrew = { error };
        }
        throw error;
      }
    }
    const ended = this.#reallyExits;
    try {
      return callReallyExit(this.#host.process);
    } finally {
      if (this.#reallyExits === ended && this.#fatalExitCode === null) this.#exiting = wasExiting;
    }
  }
  reallyExit(code: number): never {
    this.#reallyExits++;
    return this.#terminate(toUint8ExitCode(code), undefined, true, true);
  }

  beginNatural(): void {
    assertGuestAlive();
    this.#nodeExiting = true;
    if (this.#exiting) return;
    this.#exiting = true;
    completeSubmittedIo(this.#host.process);
    if (!sameRealmCallbacks(this.#host.process)) {
      endUnsettledEntry(this.#host);
      const refusal = groupHooks.refusalLeft?.();
      if (refusal !== undefined && (this.#host.readExitCode() ?? 0) === 0) {
        this.#host.writeStderr(`${refusal}\n`);
        this.#host.writeExitCode(1);
      }
    }
    // A turn: a tick a listener queues (`_exiting` cleared) runs before the realm ends.
    const turn = openTurn();
    let returned = false;
    try {
      this.#host.process.emit('exit', this.#host.readExitCode() ?? 0);
      returned = true;
    } finally {
      closeTurn(turn, returned);
    }
    completeSubmittedIo(this.#host.process);
  }

  terminateAsIs(fallback: number, joinPool: boolean): never {
    if (this.#terminal !== null) throw this.#terminal;
    const code = this.fatalStatus ?? this.#host.readExitCode() ?? fallback;
    return this.#terminate(toUint8ExitCode(code), undefined, joinPool);
  }

  /** No listener: Node sets `exitCode = 1` and emits `'exit'` 1 behind `_exiting`. */
  beginFatal(): RiftyProcessExitSignal | null {
    // The first one's: Node's process is gone before a second uncaught error.
    if (this.#fatalExitCode !== null || this.#terminal !== null) return null;
    this.#exiting = true;
    let claimed = false;
    try {
      claimed = this.#claimNodeExiting();
      if (claimed) {
        this.#host.writeExitCode(1);
        completeSubmittedIo(this.#host.process);
        this.#host.process.emit('exit', 1);
      }
    } catch {} // Node: "Nothing to be done about it at this point."
    if (claimed) completeSubmittedIo(this.#host.process);
    // Node: a fatal behind a thread's own `'exit'` leaves its status, 0 unless set.
    const unset = claimed || !this.reportsToParent ? undefined : 0;
    this.#fatalExitCode = { value: this.#host.readExitCode() ?? unset };
    return this.#terminal;
  }

  /** A broken guest diagnostic cannot escape a logical child into its host. */
  #report(error: unknown): string {
    try {
      return fatalReportText(error);
    } catch (failure) {
      if (!sameRealmCallbacks(this.#host.process)) throw failure;
      try {
        return `${noSideEffectsToString(error)}\n`;
      } catch {
        return 'Uncaught exception\n';
      }
    }
  }

  #print(error: unknown): void {
    const ended = this.#reallyExits;
    const text = this.#report(error);
    // A program's getter called `exit()`.
    if (this.#terminal !== null) throw this.#terminal;
    if (this.#reallyExits === ended) this.#host.writeStderr(text);
  }

  /** Node prints inside TriggerUncaughtException. Undo intervening jobs' exitCode writes. */
  fatal(error: unknown): never {
    if (this.#terminal !== null) throw this.#terminal;
    const toParent = this.#host.fatalToParent?.() ?? null;
    const status = this.afterReport(() =>
      toParent === null ? this.#print(error) : toParent(error),
    );
    return this.#terminate(status, { cause: error });
  }

  completeFatal(cause: unknown): never {
    this.#exiting = true;
    const code = this.fatalStatus ?? 1;
    return this.#terminate(toUint8ExitCode(code), { cause }, true, false);
  }

  get reportsToParent(): boolean {
    return (this.#host.fatalToParent?.() ?? null) !== null;
  }

  forgetFatal(): void {
    this.#fatalExitCode = null;
  }

  takeExitSignal(value: unknown): void {
    const threw = this.#exitThrew;
    this.#exitThrew = null;
    if (threw !== null && primordials.ObjectIs(threw.error, value)) this.#exiting = true;
  }

  afterReport(report: () => void): number {
    const begun = this.#fatalExitCode !== null;
    if (begun) this.#host.writeExitCode(this.#fatalExitCode?.value);
    report();
    // No fatal began (an exit-shaped value): nothing read the status.
    if (!begun && !this.#exiting) return 1;
    const value = this.#host.readExitCode();
    if (begun) this.#fatalExitCode = { value };
    return toUint8ExitCode(value ?? 1);
  }

  /** A throwing `uncaughtException` listener: stderr, status 7, no `'exit'`; a worker thread's: its parent's `'error'`, status 1. */
  listenerThrew(error: unknown): never {
    const toParent = this.#host.fatalToParent?.() ?? null;
    if (toParent === null) this.#print(error);
    else toParent(error);
    this.#exiting = true;
    return this.#terminate(toParent === null ? 7 : 1, { cause: error });
  }

  /** A fresh in-process invocation on a reused process (no-COI, test harness); `idle`: none runs. */
  reset(idle = false): void {
    this.#idle = idle;
    this.#host.writeExitCode(undefined);
    this.#exiting = false;
    this.#nodeExiting = false;
    this.#terminal = null;
    this.#fatalExitCode = null;
    this.#exitThrew = null;
    this.onEnd = null;
    this.uncaught.capture = null;
    this.uncaught.domains?.reset();
  }

  #exitSignal(status: number, died?: { readonly cause: unknown }): RiftyProcessExitSignal {
    const signal = (
      died === undefined
        ? new primordials.Error(`process.exit(${status})`)
        : new primordials.Error(`process.exit(${status})`, died)
    ) as RiftyProcessExitSignal;
    defineData(signal, 'code', RIFTY_PROCESS_EXIT);
    defineData(signal, 'exitCode', status);
    return signal;
  }

  /** `died.cause`: what a terminal ended the process for (no-COI runBin reads a gap from it). */
  #terminate(
    status: number,
    died?: { readonly cause: unknown },
    joinPool = true,
    explicit = false,
  ): never {
    assertGuestAlive();
    if (joinPool) completeSubmittedIo(this.#host.process);
    const signal = this.#exitSignal(status, died);
    if (
      explicit &&
      this.#fatalExitCode !== null &&
      this.#terminal === null &&
      this.#host.sealsExplicitExit()
    )
      throw signal;

    endCoverage(this.#host.process);
    this.#host.requestExit(signal, explicit, died !== undefined);
    this.#terminal ??= signal;
    this.onEnd?.();
    if (this.#idle) this.reset(true);
    throw signal;
  }
}

type NodeProcessExitLike = Omit<NodeProcessExit, 'exit'>;

export function attachNodeProcessExit(process: object, exit: NodeProcessExit): void {
  Object.defineProperty(process, NODE_PROCESS_LIFECYCLE, {
    value: exit,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  // Node's own enumerable accessor (`nextTick` and the streams' ticks read it).
  Object.defineProperty(process, '_exiting', {
    get: () => exit.nodeExiting,
    set: (value: unknown) => {
      exit.nodeExiting = value;
    },
    enumerable: true,
    configurable: true,
  });
  defineUncaughtCapture(process, exit.uncaught);
}

/** Null for a process that is not rifty's own. */
export function exitStateOf(process: unknown): NodeProcessExitLike | null {
  if ((typeof process !== 'object' && typeof process !== 'function') || process === null) {
    return null;
  }
  // A non-configurable own slot (`attachNodeProcessExit`): read directly, no replaceable intrinsic.
  const exit = (process as { [NODE_PROCESS_LIFECYCLE]?: NodeProcessExitLike })[
    NODE_PROCESS_LIFECYCLE
  ];
  return exit === undefined ? null : exit;
}

setProcessEndingProbe((owner) =>
  owner === undefined ? isActiveProcessExiting() : isNodeProcessExiting(owner),
);

/** True once `process`'s exit has begun (Node `_exiting`); false for a non-runtime process. */
export function isNodeProcessExiting(process: unknown): boolean {
  return exitStateOf(process)?.exiting === true;
}

/** The active process is ending (`exit()`, a fatal error): Node runs no later task. */
export function isActiveProcessExiting(): boolean {
  return lifecycleTarget(undefined)?.exit.exiting === true;
}

/** Active process's first terminal (in-process hosts settle the drain with it). */
export function readNodeProcessTerminal(target?: unknown): RiftyProcessExitSignal | null {
  return lifecycleTarget(target)?.exit.terminal ?? null;
}

/** Active runtime process has no control port (isolate guest, no-COI command). */
export function isDrainOnlyNodeProcess(): boolean {
  return lifecycleTarget(undefined)?.exit.hasExitControl === false;
}

/** The loop drained: Node's `EmitProcessBeforeExit`. True = a listener heard it. */
export function emitProcessBeforeExit(): boolean {
  const active = lifecycleTarget(undefined);
  if (active === null || isGuestDead()) return false;
  const { exitCode } = active.process as { exitCode?: unknown };
  return active.process.emit('beforeExit', (exitCode as number) | 0) === true;
}

/** Drain-only host's natural exit: `'exit'` behind `_exiting`, no terminal yet. */
export function beginNodeProcessNaturalExit(process: unknown): void {
  naturalExitState(process).beginNatural();
}

/** End a drain-only host's process with `exitCode ?? fallback` without re-emitting `'exit'`. */
export function terminateNodeProcess(process: unknown, fallback: 0 | 1): never {
  return naturalExitState(process).terminateAsIs(fallback, fallback === 1);
}

function naturalExitState(process: unknown): NodeProcessExitLike {
  const exit = exitStateOf(process);
  if (exit === null)
    throw new TypeError('process exit state target is not a runtime-owned NodeProcess');
  return exit;
}

/**
 * The active process's fatal status, Node's `exitCode ?? 1`: as the fatal's `'exit'`
 * listeners left it, else as it stands (a throw no fatal handled); 1 without a process.
 */
export function readActiveProcessFatalStatus(): number {
  const active = lifecycleTarget(undefined);
  if (active === null) return 1;
  const code = active.exit.fatalStatus ?? (active.process as { exitCode?: unknown }).exitCode;
  return typeof code === 'number' ? toUint8ExitCode(code) : 1;
}

/** `value` is rifty's exit signal (`isRiftyProcessExit`), taken as one: the process ends. */
export function takeNodeProcessExitSignal(value: unknown, target?: unknown): boolean {
  if (!isRiftyProcessExit(value)) return false;
  lifecycleTarget(target)?.exit.takeExitSignal(value);
  return true;
}

/** A new entry begins: a previous program's fatal is not this one's. */
export function forgetNodeProcessFatal(): void {
  lifecycleTarget(undefined)?.exit.forgetFatal();
}

/** `ended` is called as `process` ends. */
export function hearNodeProcessEnd(process: unknown, ended: () => void): void {
  naturalExitState(process).onEnd = ended;
}

/** `signal` ends `process` by an error no listener took: that error is its `cause`. */
export function isFatalExitSignal(process: unknown, signal: unknown): signal is { cause: unknown } {
  const exit = naturalExitState(process);
  return (
    exit.terminal === signal &&
    exit.fatalStatus !== null &&
    // Not an `exit()` of an `'exit'` listener.
    primordials.ObjectGetOwnPropertyDescriptor(signal as object, 'cause') !== undefined
  );
}

/** The active process's fatal status once `report` wrote its report (Node's order). */
export function fatalStatusAfterReport(report: () => void): number {
  const active = lifecycleTarget(undefined);
  if (active !== null) return active.exit.afterReport(report);
  report();
  return 1;
}

/**
 * Reset a reused in-process `NodeProcess` to an unset, not-exiting invocation; `idle`: to no
 * invocation, where an error is reported and an `exit()` unwinds, and the realm runs on.
 */
export function resetNodeProcessExit(process: unknown, idle?: boolean): void {
  const exit = exitStateOf(process);
  if (exit === null)
    throw new TypeError('process exit state target is not a runtime-owned NodeProcess');
  exit.reset(idle);
  rejections = 0;
}

function lifecycleTarget(
  target: unknown,
): { readonly process: LifecycleEmitter; readonly exit: NodeProcessExitLike } | null {
  const process = target ?? readActiveNodeProcess() ?? undefined;
  const exit = exitStateOf(process);
  return exit === null ? null : { process: process as LifecycleEmitter, exit };
}

/**
 * Deliver uncaught error: monitor, listeners, else fatal `'exit'` 1; throwing listener → exit 7.
 * `canceled`: asked where no listener took it (`realm-error-traps.ts`).
 */
export function dispatchUncaughtException(
  error: unknown,
  origin: UncaughtOrigin,
  target?: unknown,
  guestValue = false,
  canceled?: () => boolean,
): LifecycleDispatch {
  if (!guestValue && takeNodeProcessExitSignal(error, target)) {
    return { kind: 'exited', signal: error as RiftyProcessExitSignal };
  }
  const active = lifecycleTarget(target);
  if (active === null) return NO_PROCESS;
  if (active.exit.alreadyDead) return HANDLED;
  const { uncaught } = active.exit;
  const restoreThrow = keepThrow();
  try {
    const handled = callNoting(() => {
      active.process.emit('uncaughtExceptionMonitor', error, origin);
      let taken = true;
      if (uncaught.capture !== null) uncaught.capture(error);
      else taken = active.process.emit('uncaughtException', error, origin);
      uncaught.domains?.settle();
      return taken;
    });
    if (handled) return HANDLED;
  } catch (thrown) {
    if (sameRealmCallbacks(active.process)) {
      if (active.exit.terminal !== null && active.exit.terminal === thrown)
        return { kind: 'exited', signal: active.exit.terminal };
    } else if (isRiftyProcessExit(thrown)) return { kind: 'exited', signal: thrown };
    return { kind: 'exited', signal: catchExitSignal(() => active.exit.listenerThrew(thrown)) };
  }
  if (canceled?.() === true) return HANDLED;
  const exited = active.exit.beginFatal();
  restoreThrow();
  if (exited !== null) return { kind: 'exited', signal: exited };
  return { kind: 'unhandled', error };
}

/** `installProcessWarnings` gave it `emitWarning` before its program. */
type WarnedProcess = LifecycleEmitter & Parameters<typeof warnOfRejection>[0];

/** Rejections told in this run: Node numbers them in its warnings. */
let rejections = 0;

/** Deliver an unhandled rejection as `--unhandled-rejections` says (Node `internal/process/promises`). */
export function dispatchUnhandledRejection(
  reason: unknown,
  promise: unknown,
  target?: unknown,
): LifecycleDispatch {
  if (isRiftyProcessExit(reason)) return { kind: 'exited', signal: reason };
  const active = lifecycleTarget(target);
  if (active === null) return NO_PROCESS;
  if (active.exit.alreadyDead) return HANDLED;
  const id = ++rejections;
  const mode = nodeStartupOptions().unhandledRejections;
  // Wraps a reason without a stack.
  const uncaught = () =>
    dispatchUncaughtException(
      isErrorLike(reason) ? reason : new UnhandledPromiseRejection(reason),
      'unhandledRejection',
      target,
    );
  if (mode === 'strict') {
    const outcome = uncaught();
    if (outcome.kind !== 'handled') return outcome;
  }
  const restoreThrow = keepThrow();
  let taken: boolean;
  try {
    if (typeof promise === 'object' && promise !== null) notePromise(promise, 'rejected', reason);
    taken = callNoting(() => active.process.emit('unhandledRejection', reason, promise));
  } catch (thrown) {
    if (isRiftyProcessExit(thrown)) return { kind: 'exited', signal: thrown };
    return dispatchUncaughtException(thrown, 'uncaughtException', target);
  }
  if (mode === 'throw') {
    if (taken) return HANDLED;
    restoreThrow();
    return uncaught();
  }
  if (mode === 'warn' || (!taken && mode !== 'none'))
    warnOfRejection(active.process as WarnedProcess, reason, id);
  if (!taken && mode === 'warn-with-error-code') active.process.exitCode = 1;
  return HANDLED;
}

function catchExitSignal(run: () => never): RiftyProcessExitSignal {
  try {
    return run();
  } catch (signal) {
    if (isRiftyProcessExit(signal)) return signal;
    throw signal;
  }
}

/** The fatal terminal of an `unhandled` dispatch: stderr, then one kernel exit request. */
export function terminateFatal(error: unknown, target?: unknown): RiftyProcessExitSignal | null {
  const active = lifecycleTarget(target);
  return active === null ? null : catchExitSignal(() => active.exit.fatal(error));
}

/** Complete an already-reported fatal (direct eval) without hitting the competing-exit guard. */
export function completeNodeProcessFatal(
  process: unknown,
  cause: unknown,
): RiftyProcessExitSignal | null {
  const exit = exitStateOf(process);
  return exit === null ? null : catchExitSignal(() => exit.completeFatal(cause));
}

/** A worker thread's unhandled fatal (Node: to its parent's `'error'`); null elsewhere. */
export function terminateFatalToParent(error: unknown): RiftyProcessExitSignal | null {
  const active = lifecycleTarget(undefined);
  return active?.exit.reportsToParent ? terminateFatal(error) : null;
}

/** Node's report (`fatal-report.ts`). */
export const fatalReportText = formatFatalReport;
