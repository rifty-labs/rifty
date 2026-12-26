import type { Readable } from '@riftydev/io';
import {
  bindFrame,
  closeTurn,
  enqueueMicrotask,
  openTurn,
  turnMustWait,
} from '@riftydev/io/internal';
import { dispatchUncaughtException, undispatchedRethrowSlot } from './process-lifecycle-events.ts';

/** A callback threw: reported at once, as in Node, before the ticks and promise jobs it queued. */
function uncaught(error: unknown): void {
  const { kind } = dispatchUncaughtException(error, 'uncaughtException');
  if (kind === 'unhandled') undispatchedRethrowSlot().pending = { error };
  else if (kind !== 'no-process') return;
  enqueueMicrotask(() => {
    throw error;
  });
}

/** Run an async-API callback: its throw is uncaught, not a promise rejection. */
export function runNodeCallback<A extends unknown[]>(
  callback: (...args: A) => unknown,
  ...args: A
): void {
  if (!turnMustWait(() => runNodeCallback(callback, ...args))) runNow(callback, args);
}

function runNow<A extends unknown[]>(callback: (...args: A) => unknown, args: A): void {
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

/**
 * A child's output into its stream, in the frame of now: what a listener throws is uncaught. At once,
 * ticks waiting or not: the stream's end does not wait for them.
 */
export function pushInto(stream: Readable): (chunk: unknown) => void {
  const push = bindFrame((chunk: unknown) => stream.push(chunk));
  return (chunk) => runNow(push, [chunk]);
}
