import type { Readable } from '@riftydev/io';
import { bindFrame, closeTurn, openTurn, turnMustWait } from '@riftydev/io/internal';
import { dispatchUncaughtException, rethrowUndispatched } from './process-lifecycle-events.ts';

const queueMicrotaskPrimordial = globalThis.queueMicrotask.bind(globalThis);

/** A callback threw: reported at once, as in Node, before the ticks and promise jobs it queued. */
function uncaught(error: unknown): void {
  const { kind } = dispatchUncaughtException(error, 'uncaughtException');
  if (kind === 'unhandled') rethrowUndispatched(error);
  else if (kind === 'no-process')
    queueMicrotaskPrimordial(() => {
      throw error;
    });
}

/** Run an async-API callback: its throw is uncaught, not a promise rejection. */
export function runNodeCallback<A extends unknown[]>(
  callback: (...args: A) => unknown,
  ...args: A
): void {
  if (turnMustWait(() => runNodeCallback(callback, ...args))) return;
  const turn = openTurn();
  let returned = false;
  try {
    callback(...args);
    returned = true;
  } catch (error) {
    uncaught(error);
  } finally {
    closeTurn(turn, returned);
  }
}

/** A child's output into its stream, in the frame of now: what a listener throws is uncaught. */
export function pushInto(stream: Readable): (chunk: unknown) => void {
  const push = bindFrame((chunk: unknown) => stream.push(chunk));
  return (chunk) => {
    try {
      push(chunk);
    } catch (error) {
      uncaught(error);
    }
  };
}
