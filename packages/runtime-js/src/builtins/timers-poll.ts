/** The event loop's poll phase: callbacks of a host event, told as Node's loop polls. */
import { browserGlobals } from '@riftydev/io';
import { closeTurn, openTurn, turnMustWait } from '@riftydev/io/internal';
import { ref as keepaliveRef, unref as keepaliveUnref } from '../internal/event-loop-keepalive.ts';
import { isActiveProcessExiting } from './process-lifecycle-events.ts';

type PostTask = (run: () => void, options: { priority: 'user-blocking' }) => unknown;
const scheduler = (browserGlobals() as { scheduler?: { postTask?: PostTask } }).scheduler;
const postTask = scheduler?.postTask?.bind(scheduler);

/**
 * @internal Queues callbacks of the poll phase: before every timer and immediate an earlier one left.
 * Chromium runs a due timer between two messages, a `user-blocking` task before both. Elsewhere the
 * immediates of now: a clock the program fakes later holds none back. `holds`: the loop waits for it.
 */
export function pollCallbackQueue(): (run: () => void, holds?: boolean) => void {
  if (!postTask) {
    const { setImmediate } = globalThis;
    return (run, holds = true) => {
      const turn = setImmediate(run) as { unref?(): void };
      if (!holds) turn.unref?.();
    };
  }
  return (run, holds = true) => {
    if (holds) keepaliveRef();
    postTask(
      () => {
        if (holds) keepaliveUnref();
        if (isActiveProcessExiting() || turnMustWait(run)) return;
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
 * @internal An event of the poll phase is over: Node runs the immediates that wait, then the timers.
 * Here each is a message, and Chromium runs a due timer ahead of a message posted after it. So each in
 * `waiting` gets a `user-blocking` task too, in their order; its message then finds nothing to run.
 * In the timers phase nothing: Node ends that first.
 */
export function immediatesFirst(
  waiting: ReadonlyMap<number, unknown>,
  runTurn: (id: number) => void,
  timersPhase: () => boolean,
): () => void {
  let last = 0;
  return () => {
    if (!postTask || timersPhase()) return;
    for (const id of waiting.keys()) {
      if (id <= last) continue;
      last = id;
      postTask(
        () => {
          try {
            runTurn(id);
          } catch (error) {
            browserGlobals().reportError(error); // A task's throw would be a rejection.
          }
        },
        { priority: 'user-blocking' },
      );
    }
  };
}
