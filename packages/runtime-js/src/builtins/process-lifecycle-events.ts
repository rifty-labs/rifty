/**
 * Node process lifecycle (ADR-0445): uncaught errors/unhandled rejections reach the active process's
 * listeners before any terminal path. Another bundle reaches the state via the `Symbol.for` slot.
 */
import { kEnhanceStackBeforeInspector, primordials, setProcessEndingProbe } from '@riftydev/io';
import { closeTurn, notePromise, openTurn } from '@riftydev/io/internal';
import { assertGuestAlive, isGuestDead } from '@riftydev/kernel/internal';
import { defineData } from '../internal/primordial-error.ts';
import { endUnsettledEntry } from './entry-unsettled-await.ts';
import { FATAL_TRAILER, formatFatalReport, formatFatalStack } from './fatal-report.ts';
import { completeSubmittedIo } from './fs-io-submitted.ts';
import { readActiveNodeProcess, sameRealmCallbacks } from './process-bootstrap-identity.ts';
import { toUint8ExitCode } from './process-exit-code.ts';
import { callReallyExit } from './process-really-exit.ts';
import { type UncaughtHooks, defineUncaughtCapture } from './process-uncaught-capture.ts';
import {
  UnhandledPromiseRejection,
  isErrorLike,
  noSideEffectsToString,
} from './rejection-reason-text.ts';

const NODE_PROCESS_LIFECYCLE = Symbol.for('rifty.runtime-js.process-lifecycle.v1');
const UNDISPATCHED_RETHROW = Symbol.for('rifty.runtime-js.process-undispatched-rethrow.v1');
const RIFTY_PROCESS_EXIT = 'RIFTY_PROCESS_EXIT';

const queueMicrotaskPrimordial = globalThis.queueMicrotask.bind(globalThis);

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

export interface RiftyProcessExitSignal extends Error {
  readonly code: typeof RIFTY_PROCESS_EXIT;
  readonly exitCode: number;
}

export function isRiftyProcessExit(value: unknown): value is RiftyProcessExitSignal {
  try {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as { readonly code?: unknown }).code === RIFTY_PROCESS_EXIT &&
      typeof (value as { readonly exitCode?: unknown }).exitCode === 'number'
    );
  } catch {
    // A guest's value that cannot be read (a revoked Proxy, a throwing getter) is none of ours.
    return false;
  }
}

/** A realm report's guest answer: canceled? Read once its dispatch is over (`settleReports`). */
type ReportCanceled = () => boolean;

interface LifecycleEmitter {
  emit(event: string, ...args: unknown[]): boolean;
}

export interface NodeProcessExitHost {
  readonly process: LifecycleEmitter;
  readExitCode(): number | undefined;
  writeExitCode(value: unknown): void;
  writeStderr(text: string): void;
  /**
   * Request the kernel exit for `signal` (eval-owned or control port; the port sends once).
   * `explicit`: Node's `exit()`, which never returns — a host that can, does not.
   */
  requestExit(signal: RiftyProcessExitSignal, explicit: boolean): void;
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
 * nested exit wins. A realm report stands unless the guest cancels all reports of that error (ADR-0340).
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
  /** The begun fatal's error, prior `exiting`, open realm reports, and any deferred explicit exit. */
  #fatalFor: {
    readonly error: unknown;
    readonly exiting: boolean;
    open: ReportCanceled[];
    stands: boolean | null;
    deferredExit: { readonly status: number } | null;
  } | null = null;
  /** The value an `exit()`'s throwing `'exit'` listener threw (`takeExitSignal`). */
  #exitThrew: { readonly error: unknown } | null = null;
  #reallyExits = 0;
  readonly uncaught: UncaughtHooks = { capture: null, domains: null };

  constructor(host: NodeProcessExitHost) {
    this.#host = host;
  }

  get exiting(): boolean {
    // A signal's default action ends in `reallyExit` alone: a terminal without `exit()`.
    return this.#exiting || this.#terminal !== null || isGuestDead();
  }

  get fatalStatus(): number | null {
    return this.#fatalExitCode === null ? null : (this.#fatalExitCode.value ?? 1);
  }

  /** The fatal error whose report is the browser's, and stands. */
  get realmFatal(): { readonly error: unknown } | null {
    return this.#fatalFor?.stands === true ? this.#fatalFor : null;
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
    if (!sameRealmCallbacks(this.#host.process)) endUnsettledEntry(this.#host);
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
  beginFatal(error: unknown): RiftyProcessExitSignal | null {
    // The first one's: Node's process is gone before a second uncaught error.
    if (this.#fatalExitCode !== null || this.#terminal !== null) return null;
    this.#fatalFor = {
      error,
      exiting: this.#exiting,
      open: [],
      stands: null,
      deferredExit: null,
    };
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

  /** Node prints inside TriggerUncaughtException. Undo intervening jobs' exitCode writes. */
  fatal(error: unknown): never {
    if (this.#terminal !== null) throw this.#terminal;
    const toParent = this.#host.fatalToParent?.() ?? null;
    const status = this.afterReport(() =>
      toParent === null ? this.#host.writeStderr(this.#report(error)) : toParent(error),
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
    this.#fatalFor = null;
  }

  openReport(error: unknown, canceled: ReportCanceled): void {
    const fatal = this.#fatalFor;
    if (fatal === null) return;
    fatal.stands ??= !primordials.ObjectIs(fatal.error, error);
    fatal.open[fatal.open.length] = canceled;
  }

  settleReports(): void {
    const fatal = this.#fatalFor;
    if (fatal === null || fatal.open.length === 0) return;
    for (let i = 0; i < fatal.open.length; i++) if (!fatal.open[i]?.()) fatal.stands = true;
    fatal.open = [];
    if (fatal.stands || this.#terminal !== null) return;
    const deferred = fatal.deferredExit;
    this.#fatalExitCode = null;
    this.#fatalFor = null;
    if (deferred !== null) {
      const signal = this.#exitSignal(deferred.status);
      this.#terminal = signal;
      this.#host.requestExit(signal, true);
      return;
    }
    this.#exiting = fatal.exiting;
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
    if (toParent === null) this.#host.writeStderr(this.#report(error));
    else toParent(error);
    this.#exiting = true;
    return this.#terminate(toParent === null ? 7 : 1, { cause: error });
  }

  /** A fresh in-process invocation on a reused process (no-COI, test harness). */
  reset(): void {
    this.#host.writeExitCode(undefined);
    this.#exiting = false;
    this.#nodeExiting = false;
    this.#terminal = null;
    this.#fatalExitCode = null;
    this.#fatalFor = null;
    this.#exitThrew = null;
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
    ) {
      const fatal = this.#fatalFor;
      if (fatal === null || fatal.open.length === 0 || fatal.stands) throw signal;
      let allCanceled = true;
      for (let i = 0; i < fatal.open.length; i++) {
        if (!fatal.open[i]?.()) {
          allCanceled = false;
          break;
        }
      }
      if (!allCanceled) {
        fatal.deferredExit ??= { status };
        throw signal;
      }
      const first =
        fatal.deferredExit === null ? signal : this.#exitSignal(fatal.deferredExit.status);
      fatal.open = [];
      this.#fatalExitCode = null;
      this.#fatalFor = null;
      this.#terminal = first;
      this.#host.requestExit(first, true);
      throw signal;
    }
    this.#host.requestExit(signal, explicit);
    this.#terminal ??= signal;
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

/** `report` hears the fatal error of a natural exit that only the browser reported, and its status. */
export function reportNaturalExitFatal(
  process: unknown,
  report: (error: unknown, status: number) => void,
): void {
  const fatal = naturalExitState(process).realmFatal;
  if (fatal !== null) report(fatal.error, readActiveProcessFatalStatus());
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

/**
 * `error`'s report is left to the browser: a guest listener after rifty's may cancel it (ADR-0340).
 * Settled in a microtask — Chromium and Firefox run it once the dispatch is over, before the next
 * task (probe, #635) — or by the next dispatch, whichever comes first.
 */
export function leaveNodeProcessFatalReport(error: unknown, canceled: ReportCanceled): void {
  const exit = lifecycleTarget(undefined)?.exit;
  if (exit === undefined) return;
  exit.openReport(error, canceled);
  queueMicrotaskPrimordial(() => exit.settleReports());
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

/** The active process's fatal status once `report` wrote its report (Node's order). */
export function fatalStatusAfterReport(report: () => void): number {
  const active = lifecycleTarget(undefined);
  if (active !== null) return active.exit.afterReport(report);
  report();
  return 1;
}

/** Reset a reused in-process `NodeProcess` to an unset, not-exiting invocation. */
export function resetNodeProcessExit(process: unknown): void {
  const exit = exitStateOf(process);
  if (exit === null)
    throw new TypeError('process exit state target is not a runtime-owned NodeProcess');
  exit.reset();
}

function lifecycleTarget(
  target: unknown,
): { readonly process: LifecycleEmitter; readonly exit: NodeProcessExitLike } | null {
  const process = target ?? readActiveNodeProcess() ?? undefined;
  const exit = exitStateOf(process);
  return exit === null ? null : { process: process as LifecycleEmitter, exit };
}

/** Deliver uncaught error: monitor, listeners, else fatal `'exit'` 1; throwing listener → exit 7. */
export function dispatchUncaughtException(
  error: unknown,
  origin: UncaughtOrigin,
  target?: unknown,
  guestValue = false,
): LifecycleDispatch {
  if (!guestValue && takeNodeProcessExitSignal(error, target)) {
    return { kind: 'exited', signal: error as RiftyProcessExitSignal };
  }
  const active = lifecycleTarget(target);
  if (active === null) return NO_PROCESS;
  active.exit.settleReports();
  if (active.exit.alreadyDead) return HANDLED;
  const { uncaught } = active.exit;
  try {
    active.process.emit('uncaughtExceptionMonitor', error, origin);
    let handled = true;
    if (uncaught.capture !== null) uncaught.capture(error);
    else handled = active.process.emit('uncaughtException', error, origin);
    uncaught.domains?.settle();
    if (handled) return HANDLED;
  } catch (thrown) {
    if (sameRealmCallbacks(active.process)) {
      if (active.exit.terminal !== null && active.exit.terminal === thrown)
        return { kind: 'exited', signal: active.exit.terminal };
    } else if (isRiftyProcessExit(thrown)) return { kind: 'exited', signal: thrown };
    return { kind: 'exited', signal: catchExitSignal(() => active.exit.listenerThrew(thrown)) };
  }
  const exited = active.exit.beginFatal(error);
  if (exited !== null) return { kind: 'exited', signal: exited };
  return { kind: 'unhandled', error };
}

/** Deliver unhandled rejection, else `uncaughtException` (wrapping stackless reasons). */
export function dispatchUnhandledRejection(
  reason: unknown,
  promise: unknown,
  target?: unknown,
): LifecycleDispatch {
  if (isRiftyProcessExit(reason)) return { kind: 'exited', signal: reason };
  const active = lifecycleTarget(target);
  if (active === null) return NO_PROCESS;
  active.exit.settleReports();
  if (active.exit.alreadyDead) return HANDLED;
  try {
    if (typeof promise === 'object' && promise !== null) notePromise(promise, 'rejected', reason);
    const domain = active.exit.uncaught.domains?.of(promise);
    if (
      domain
        ? domain.emit('error', reason)
        : active.process.emit('unhandledRejection', reason, promise)
    )
      return HANDLED;
  } catch (thrown) {
    if (isRiftyProcessExit(thrown)) return { kind: 'exited', signal: thrown };
    return dispatchUncaughtException(thrown, 'uncaughtException', target);
  }
  const error = isErrorLike(reason) ? reason : new UnhandledPromiseRejection(reason);
  return dispatchUncaughtException(error, 'unhandledRejection', target);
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

interface UndispatchedRethrowSlot {
  pending: { readonly error: unknown } | null;
}

export function undispatchedRethrowSlot(): UndispatchedRethrowSlot {
  const realm = globalThis as typeof globalThis & {
    [UNDISPATCHED_RETHROW]?: UndispatchedRethrowSlot;
  };
  if (realm[UNDISPATCHED_RETHROW] === undefined) {
    defineData(
      realm,
      UNDISPATCHED_RETHROW,
      {
        pending: null,
      } satisfies UndispatchedRethrowSlot,
      false,
    );
  }
  return realm[UNDISPATCHED_RETHROW] as UndispatchedRethrowSlot;
}

/** Hand an already-dispatched fatal to the realm `error` trap without dispatching again. */
export function rethrowUndispatched(error: unknown): void {
  undispatchedRethrowSlot().pending = { error };
  queueMicrotaskPrimordial(() => {
    throw error;
  });
}

/** True once for the error `rethrowUndispatched` handed over. */
export function takeUndispatchedRethrow(error: unknown): boolean {
  const slot = undispatchedRethrowSlot();
  if (slot.pending === null || !primordials.ObjectIs(slot.pending.error, error)) return false;
  slot.pending = null;
  return true;
}

/** main's fatal text for a thrown value (every host but the isolate guest). */
function formatThrown(error: unknown): string {
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
  return noSideEffectsToString(error);
}

let nodeFatalReport = false;

/** Isolate guest switch (ADR-0557/0571): use Node's fatal report (`fatal-report.ts`). */
export function installNodeFatalReport(): void {
  nodeFatalReport = true;
}

/** Whether the realm prints Node's fatal report (`installNodeFatalReport`). */
export function nodeFatalReportInstalled(): boolean {
  return nodeFatalReport;
}

/** Node `fatalExceptionStackEnhancers.beforeInspector` (`kEnhanceStackBeforeInspector`). */
function beforeInspector(error: unknown): void {
  if ((typeof error !== 'object' && typeof error !== 'function') || error === null) return;
  const enhance = (error as Record<symbol, unknown>)[kEnhanceStackBeforeInspector];
  if (typeof enhance !== 'function') return;
  try {
    (error as { stack?: unknown }).stack = (enhance as () => unknown)();
  } catch {
    // Node: enhancing only; a failure leaves the stack.
  }
}

/** Fatal text: `err.stack` on browser hosts, or Node's report in isolate guest (with fallbacks). */
export function fatalReportText(error: unknown): string {
  beforeInspector(error);
  if (!nodeFatalReport) return `${formatThrown(error)}\n`;
  try {
    return formatFatalReport(error);
  } catch {
    try {
      return formatFatalStack(error) ?? `${noSideEffectsToString(error)}\n${FATAL_TRAILER}`;
    } catch {
      return `Uncaught exception\n${FATAL_TRAILER}`;
    }
  }
}
