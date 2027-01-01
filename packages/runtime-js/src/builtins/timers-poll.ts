/** The event loop's poll phase: callbacks of a host event, told as Node's loop polls. */
import { browserGlobals, loopTurns, primordials, setPollEnd } from '@riftydev/io';
import {
  asyncContext,
  closeTurn,
  cutWork,
  keptSetImmediate,
  openTurn,
  pageWork,
  turnMustWait,
} from '@riftydev/io/internal';
import { ref as keepaliveRef, unref as keepaliveUnref } from '../internal/event-loop-keepalive.ts';
import { isActiveProcessExiting } from './process-lifecycle-events.ts';

type PostTask = (run: () => void, options: { priority: 'user-blocking' }) => unknown;
const scheduler = (browserGlobals() as { scheduler?: { postTask?: PostTask } }).scheduler;
const postTask = scheduler?.postTask?.bind(scheduler);
const { ArrayPrototypePush: push, ArrayPrototypeSort: sort } = primordials;

/**
 * @internal Queues callbacks of the poll phase: before every timer and immediate an earlier one left.
 * Chromium runs a due timer between two messages, a `user-blocking` task before both. Elsewhere the
 * `setImmediate`, the realm's of now unless given: a clock the program fakes later holds none back. `holds`: the loop waits for it.
 */
export function pollCallbackQueue(
  setImmediate: (run: () => void) => unknown = keptSetImmediate() ?? globalThis.setImmediate,
): (run: () => void, holds?: boolean) => void {
  if (!postTask) {
    return (run, holds = true) => {
      const turn = setImmediate(run) as { unref?(): void };
      if (!holds) turn.unref?.();
    };
  }
  return (run, holds = true) => {
    if (holds) keepaliveRef();
    const frame = asyncContext.c; // the task has none
    postTask(
      () => {
        if (holds) keepaliveUnref();
        if (isActiveProcessExiting() && !pageWork(frame)) return cutWork(frame);
        if (turnMustWait(run)) return;
        const turn = openTurn();
        let returned = false;
        try {
          run();
          returned = true;
        } catch (error) {
          // A task's throw would be a rejection.
          browserGlobals().reportError(error);
        } finally {
          closeTurn(turn, returned);
        }
      },
      { priority: 'user-blocking' },
    );
  };
}

/**
 * A timer's due time by Node's clock (ms, whole), and its place among all that were armed. A turn of
 * rifty's own (`loopTurns`) is never due.
 */
export interface Arming {
  readonly due: number;
  readonly nth: number;
}
interface TimerScope<T> {
  readonly armed: ReadonlySet<T>;
  readonly dispatch: (timer: T) => void;
}

/** Ahead of every message and due timer, in the order of the calls. */
function runAhead(run: () => void): void {
  postTask!(
    () => {
      try {
        run();
      } catch (error) {
        browserGlobals().reportError(error); // A task's throw would be a rejection.
      }
    },
    { priority: 'user-blocking' },
  );
}

/**
 * @internal An event of the poll phase is over: Node runs the immediates that wait, then the timers.
 * Here each immediate is a message, and Chromium runs a due timer ahead of a message posted after it.
 * So each in `waiting` gets a `user-blocking` task too, in their order; its message then finds nothing
 * to run. If the event was one of Node's timers phase, that phase ends first: here, by running its
 * timers, since Chromium may bring a long one some ms late, behind a shorter one due after it.
 * `arming`: what `arm` gave the timer; `fires` is told each that fires, while it is armed.
 */
export function immediatesFirst<T>(
  waiting: ReadonlyMap<number, unknown>,
  runTurn: (id: number) => void,
  timers: () => TimerScope<T>,
  arming: (timer: T) => Arming,
  now: () => number,
) {
  let last = 0;
  let armings = 0;
  /** The timers phase that began last: those due then are its own, one armed or due while it runs is not. */
  let phase: Arming = { due: 0, nth: 0 };
  /** Whose phase is being ended: once for all its events. */
  let ending: ReadonlySet<T> | undefined;
  const inPhase = (timer: T): boolean => {
    const { due, nth } = arming(timer);
    return due <= phase.due && nth <= phase.nth;
  };
  const immediates = (): void => {
    for (const id of waiting.keys()) {
      if (id <= last) continue;
      last = id;
      runAhead(() => runTurn(id));
    }
  };
  setPollEnd(() => {
    if (!postTask) return;
    const { armed, dispatch } = timers();
    if (ending === armed) return; // Its immediates come behind the phase too.
    const left: T[] = [];
    for (const timer of armed) if (inPhase(timer)) push(left, timer);
    sort(left, (a, b) => arming(a).due - arming(b).due);
    let at = 0;
    const endPhase = (): void => {
      let timer = left[at++];
      // Cleared or refreshed meanwhile: not the phase's.
      while (timer && !(armed.has(timer) && inPhase(timer))) timer = left[at++];
      if (timer) {
        runAhead(endPhase);
        dispatch(timer);
      } else {
        ending = undefined;
        immediates();
      }
    };
    if (left.length === 0) return immediates();
    ending = armed;
    runAhead(endPhase);
  });
  return {
    arm: (due: number, run: unknown): Arming => ({
      due: loopTurns.has(run as object) ? Number.POSITIVE_INFINITY : due,
      nth: ++armings,
    }),
    fires(timer: T): void {
      const { due } = arming(timer);
      if (due === Number.POSITIVE_INFINITY || inPhase(timer)) return;
      const time = now(); // The host may bring a delay of 0 ahead of its ms.
      phase = { due: time > due ? time : due, nth: armings };
    },
  };
}
