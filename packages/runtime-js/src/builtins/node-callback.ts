import { type Readable, setCallbackRunner } from '@riftydev/io';
import {
  bindFrame,
  closeTurn,
  enqueueMicrotask,
  openTurn,
  runTurn,
  turnMustWait,
} from '@riftydev/io/internal';
import { endByUncaughtError } from '../internal/realm-error-traps.ts';
import { callNoting } from '../internal/throw-place.ts';

/** A callback threw: reported at once, as in Node, before the ticks and promise jobs it queued. True: a handler took it. */
function uncaught(error: unknown): boolean {
  const kind = endByUncaughtError(error);
  if (kind === 'not-ours')
    enqueueMicrotask(() => {
      throw error;
    });
  return kind === 'handled';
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
    callNoting(callback, undefined, ...args);
    returned = true;
  } catch (error) {
    returned = uncaught(error);
  } finally {
    closeTurn(turn, returned);
  }
}

setCallbackRunner(runNodeCallback);

/**
 * A child's output into its stream, in the frame of now: what a listener throws is uncaught. In a turn
 * opened here, so at once, ticks waiting or not: the stream's end does not wait for them.
 */
export function pushInto(stream: Readable): (chunk: unknown) => void {
  const push = bindFrame((chunk: unknown) => stream.push(chunk));
  return (chunk) => runTurn(() => runNodeCallback(push, chunk));
}
