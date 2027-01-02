/**
 * What a worker realm does with an error nothing caught (ADR-0445): the traps on its global scope
 * and the answer behind them, which a host with a delivery of its own (the isolate) calls itself.
 * The loop they report to: `event-loop-keepalive.ts`.
 */
import { browserGlobals } from '@riftydev/io';
import { closeTurn, openTurn, rejectionFrame, runInFrame, runReport } from '@riftydev/io/internal';
import { setKernelDrainHook, setKernelFatalStatusHook } from '@riftydev/kernel';
import { projectFatalEvalRejection } from '../builtins/fatal-report.ts';
import { readActiveNodeProcess } from '../builtins/process-bootstrap-identity.ts';
import {
  dispatchUncaughtException,
  dispatchUnhandledRejection,
  isRiftyProcessExit,
  readActiveProcessFatalStatus,
  readNodeProcessTerminal,
  takeNodeProcessExitSignal,
  terminateFatal,
} from '../builtins/process-lifecycle-events.ts';
import {
  awaitDrain,
  beginNodeEvalUnhandled,
  countRejectionEvent,
  recordRejection,
} from './event-loop-keepalive.ts';
import {
  errorOwner,
  hearThrows,
  noteRejection,
  noteThrow,
  ownErrors,
  throwOn,
  thrownAt,
} from './throw-place.ts';

/** A kernel child's without `serve: true` (ADR-0152 §4): a net against a hang or a leak, not Node's. */
const CHILD_DRAIN_CAP_MS = 30_000;

interface RejectionEventLike {
  reason: unknown;
  promise?: unknown;
  preventDefault?(): void;
}
interface RejectionTarget {
  addEventListener(type: 'unhandledrejection', cb: (ev: RejectionEventLike) => void): void;
}

interface ErrorEventLike {
  readonly error?: unknown;
  readonly message?: unknown;
  preventDefault?(): void;
  stopImmediatePropagation?(): void;
}
interface ErrorTarget {
  dispatchEvent?(event: Event): boolean;
  addEventListener(type: 'error', cb: (ev: ErrorEventLike) => void): void;
}

/**
 * An uncaught error of `target` (the active process): its listeners, then the realm's (ADR-0340),
 * else the report and the end, here and now (ADR-0445).
 * `guestValue`: the host knows it is no exit signal, so its brand is not read (guest getters).
 */
// No spread: it reads the program's `Array.prototype[Symbol.iterator]`.
export const endByUncaughtError: typeof endBy = (error, target, guestValue) =>
  runReport(() => endBy(error, target, guestValue));

function endBy(
  error: unknown,
  target?: unknown,
  guestValue = false,
): 'handled' | 'ended' | 'not-ours' {
  const ask = errorOwner();
  const { kind } = dispatchUncaughtException(
    error,
    'uncaughtException',
    target,
    guestValue,
    () => ask?.(error) === true,
  );
  if (kind === 'handled') return kind;
  if (kind === 'no-process' || (kind === 'unhandled' && ask === undefined)) return 'not-ours';
  if (kind === 'unhandled' && !beginNodeEvalUnhandled(error, 'uncaught-error'))
    terminateFatal(error, target);
  return 'ended';
}

/**
 * A realm where the process an error is dispatched to may not be its own (a same-realm child's
 * continuation runs as its parent, `same-realm-child-after-await`): true, the host told of it itself.
 */
let unowned: ((reason: unknown, kind: 'error' | 'rejection') => boolean) | undefined;
export function claimUnownedErrors(
  claim: (reason: unknown, kind: 'error' | 'rejection') => boolean,
): void {
  unowned = claim;
}

/** A realm-uncaught error. True = cancel the browser's report. */
export function handleRealmUncaughtError(reason: unknown, guestValue = false): boolean {
  if (!guestValue && takeNodeProcessExitSignal(reason)) return true;
  if (unowned?.(reason, 'error')) return true;
  // Asked just now: a Proxy's trap runs no second time.
  if (endByUncaughtError(reason, undefined, true) !== 'not-ours') return true;
  return beginNodeEvalUnhandled(reason, 'uncaught-error');
}

/**
 * A realm-unhandled rejection (ADR-0445): process listeners first; unhandled →
 * the eval terminal claim, else the fatal terminal runs now (stderr, one exit
 * request) and the drain settles with its exit signal. True = cancel the
 * browser report. An exit signal is never dispatched: the drain carries its code.
 */
export function handleRealmUnhandledRejection(reason: unknown, promise: unknown): boolean {
  // Its listeners run in the async context it was rejected in, as in Node.
  const frame = rejectionFrame(promise, reason);
  if (frame !== undefined)
    return runInFrame(frame, unhandled, undefined, [reason, promise]) as boolean;
  lost = true;
  try {
    return unhandled(reason, promise);
  } finally {
    lost = false;
  }
}

let lost = false;
/** A rejection is told now, and nothing knows its async context (`rejectionFrame`). */
export const rejectionIsLost = (): boolean => lost;

function unhandled(reason: unknown, promise: unknown): boolean {
  countRejectionEvent();
  noteRejection(reason);
  // An exit signal requested its exit when thrown; one that is not this run's
  // terminal belongs to an earlier invocation of a reused process (no-COI) and
  // must not end the current one. Node's exit() never rejects anything.
  if (isRiftyProcessExit(reason) && readNodeProcessTerminal() !== reason) return true;
  if (!isRiftyProcessExit(reason) && unowned?.(reason, 'rejection')) return true;
  const outcome = isRiftyProcessExit(reason) ? null : dispatchUnhandledRejection(reason, promise);
  if (outcome?.kind === 'handled' || outcome?.kind === 'exited') return true;
  // Node's fatal reason: an `Error` as is, any other value wrapped as
  // `UnhandledPromiseRejection` by the dispatch.
  const fatalReason = outcome?.kind === 'unhandled' ? outcome.error : reason;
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

/**
 * An `EventTarget` listener's error, thrown on from a tick as Node's `event_target.js` does: what
 * dispatched goes on. False: `exit()` unwinds, or the errors are not ours.
 */
export function throwFromTick(error: unknown): boolean {
  const process = readActiveNodeProcess() as { nextTick(run: () => void): void } | null;
  if (process === null || errorOwner() === undefined || isRiftyProcessExit(error)) return false;
  process.nextTick(() => throwOn(error));
  return true;
}

/** `target` is asked once more, with an event the program may cancel without the browser's report. */
function askListeners(target: ErrorTarget, error: unknown): boolean {
  const { ErrorEvent } = browserGlobals();
  if (typeof ErrorEvent !== 'function') return false;
  const event = new ErrorEvent('error', { cancelable: true, error, ...thrownAt(error) });
  asked = event;
  try {
    target.dispatchEvent?.(event);
  } finally {
    asked = null;
  }
  const { defaultPrevented } = event;
  // The host's own listener looks later (`@riftydev/kernel` worker-entry): the report is ours.
  event.preventDefault();
  return defaultPrevented;
}
let asked: ErrorEventLike | null = null;

export function installUnhandledErrorTrap(
  target: ErrorTarget = browserGlobals() as unknown as ErrorTarget,
): void {
  target.addEventListener('error', (event) => {
    if (event === asked || noteThrow(event)) return;
    // Thrown by a listener of `asked`: the first error's report stands, as in a page.
    if (asked !== null) return void event.preventDefault?.();
    const reason =
      'error' in event
        ? event.error
        : typeof event.message === 'string'
          ? new Error(event.message)
          : new Error('Worker terminated by an uncaught error');
    const turn = openTurn();
    hearThrows(false);
    try {
      if (!handleRealmUncaughtError(reason)) return;
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
    } finally {
      try {
        // The ticks run inside this event too: no other one would tell of their throw.
        closeTurn(turn, true);
      } finally {
        hearThrows(true);
      }
    }
  });
  ownErrors((error) => askListeners(target, error));
  hearThrows(true);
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
  target: RejectionTarget = browserGlobals() as unknown as RejectionTarget,
): void {
  target.addEventListener('unhandledrejection', (ev: RejectionEventLike) => {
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
