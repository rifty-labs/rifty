/**
 * What a worker realm does with an error nothing caught (ADR-0445): the traps on its global scope
 * and the answer behind them, which a host with a delivery of its own (the isolate) calls itself.
 * The loop they report to: `event-loop-keepalive.ts`.
 */
import { asyncContext, closeTurn, openTurn } from '@riftydev/io/internal';
import { setKernelDrainHook, setKernelFatalStatusHook } from '@riftydev/kernel';
import { projectFatalEvalRejection } from '../builtins/fatal-report.ts';
import {
  dispatchUncaughtException,
  dispatchUnhandledRejection,
  isRiftyProcessExit,
  leaveNodeProcessFatalReport,
  nodeFatalReportInstalled,
  readActiveProcessFatalStatus,
  readNodeProcessTerminal,
  takeNodeProcessExitSignal,
  takeUndispatchedRethrow,
  terminateFatal,
  terminateFatalToParent,
} from '../builtins/process-lifecycle-events.ts';
import {
  awaitDrain,
  beginNodeEvalUnhandled,
  countRejectionEvent,
  recordRejection,
} from './event-loop-keepalive.ts';

/** A kernel child's without `serve: true` (ADR-0152 §4): a net against a hang or a leak, not Node's. */
const CHILD_DRAIN_CAP_MS = 30_000;

interface RejectionEventLike {
  reason: unknown;
  promise?: unknown;
  preventDefault?(): void;
  stopImmediatePropagation?(): void;
}
interface RejectionTarget {
  addEventListener(type: 'unhandledrejection', cb: (ev: RejectionEventLike) => void): void;
}

interface ErrorEventLike {
  readonly error?: unknown;
  readonly message?: unknown;
  readonly defaultPrevented?: boolean;
  preventDefault?(): void;
}
interface ErrorTarget {
  addEventListener(type: 'error', cb: (ev: ErrorEventLike) => void): void;
}

/**
 * A realm-uncaught error (ADR-0445): process listeners first; unhandled → the
 * eval terminal claim, else the default Worker report. True = cancel the report.
 * `guestValue`: the host knows it is no exit signal, so its brand is not read (guest getters).
 */
export function handleRealmUncaughtError(reason: unknown, guestValue = false): boolean {
  if (!guestValue && takeNodeProcessExitSignal(reason)) return true;
  if (!takeUndispatchedRethrow(reason)) {
    const { kind } = dispatchUncaughtException(reason, 'uncaughtException', undefined, guestValue);
    if (kind === 'handled' || kind === 'exited') return true;
  }
  // A worker thread's goes to its parent's 'error' on the exit's port, ahead of the exit.
  if (terminateFatalToParent(reason) !== null) return true;
  return beginNodeEvalUnhandled(reason, 'uncaught-error');
}

/**
 * A realm-unhandled rejection (ADR-0445): process listeners first; unhandled →
 * the eval terminal claim, else the fatal terminal runs now (stderr, one exit
 * request) and the drain settles with its exit signal. True = cancel the
 * browser report. An exit signal is never dispatched: the drain carries its code.
 */
export function handleRealmUnhandledRejection(reason: unknown, promise: unknown): boolean {
  if (asyncContext.domains?.marked(reason)) return true;
  countRejectionEvent();
  // An exit signal requested its exit when thrown; one that is not this run's
  // terminal belongs to an earlier invocation of a reused process (no-COI) and
  // must not end the current one. Node's exit() never rejects anything.
  if (isRiftyProcessExit(reason) && readNodeProcessTerminal() !== reason) return true;
  const outcome = isRiftyProcessExit(reason) ? null : dispatchUnhandledRejection(reason, promise);
  if (outcome?.kind === 'handled' || outcome?.kind === 'exited') return true;
  // Node's fatal reason: an `Error` as is, any other value wrapped as
  // `UnhandledPromiseRejection` by the dispatch.
  const fatalReason =
    outcome?.kind === 'unhandled' && nodeFatalReportInstalled() ? outcome.error : reason;
  if (beginNodeEvalUnhandled(fatalReason, 'rejection')) return true;
  // No claim: past an eval's drain (a natural exit's 'exit' listeners) it still decorates.
  const fatal =
    outcome?.kind === 'unhandled'
      ? terminateFatal(
          readNodeProcessTerminal() === null
            ? projectFatalEvalRejection(outcome.error)
            : outcome.error,
        )
      : null;
  recordRejection(fatal ?? reason);
  // A current exit signal still settles the drain, but is never a guest error.
  return isRiftyProcessExit(reason) || fatal !== null;
}

export function installUnhandledErrorTrap(
  target: ErrorTarget = self as unknown as ErrorTarget,
): void {
  target.addEventListener('error', (event) => {
    const reason =
      'error' in event
        ? event.error
        : typeof event.message === 'string'
          ? new Error(event.message)
          : new Error('Worker terminated by an uncaught error');
    const turn = openTurn();
    try {
      if (handleRealmUncaughtError(reason)) return void event.preventDefault?.();
    } finally {
      closeTurn(turn, true);
    }
    leaveNodeProcessFatalReport(reason, () => event.defaultPrevented === true);
  });
}

/**
 * Trap async unhandled rejections in the worker realm. A try/catch around the
 * entry CANNOT see an async rejection (it's not thrown synchronously); this
 * listener is the only way to make a detached `promise.then` that rejects fail
 * LOUDLY.
 *
 * Eval claims are controlled terminal paths: print flushes before the drain or
 * served-worker fallback emits the diagnostic and exit. Other realms run the
 * process's fatal terminal at once (ADR-0445 rule 3); a realm without a process
 * keeps default reporting while its run-to-completion drain records the reason.
 */
export function installUnhandledRejectionTrap(
  target: RejectionTarget = self as unknown as RejectionTarget,
): void {
  target.addEventListener('unhandledrejection', (ev: RejectionEventLike) => {
    if (asyncContext.domains?.marked(ev.reason)) {
      // rifty's own: no listener of the program sees it.
      ev.preventDefault?.();
      ev.stopImmediatePropagation?.();
      return;
    }
    const turn = openTurn();
    try {
      if (handleRealmUnhandledRejection(ev.reason, ev.promise)) ev.preventDefault?.();
    } finally {
      closeTurn(turn, true);
    }
  });
}

/**
 * Install the full keepalive surface in a worker realm: the unhandledrejection
 * trap + register the kernel drain hook (the kernel awaits it for
 * run-to-completion children only). Call once during the worker bootstrap,
 * alongside the process-shim install.
 */
export function installEventLoopKeepalive(): void {
  installUnhandledRejectionTrap();
  installUnhandledErrorTrap();
  setKernelDrainHook(() => awaitDrain({ capMs: CHILD_DRAIN_CAP_MS }));
  // A kernel child's entry throw ends with Node's fatal status, not always 1.
  setKernelFatalStatusHook(readActiveProcessFatalStatus);
}
