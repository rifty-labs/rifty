import { closeTurn, openTurn, turnMustWait } from '@riftydev/io/internal';

const queueMicrotaskPrimordial = globalThis.queueMicrotask.bind(globalThis);

/** Run an async-API callback so its throw hits the realm `error` trap, not a promise rejection. */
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
    queueMicrotaskPrimordial(() => {
      throw error;
    });
  } finally {
    closeTurn(turn, returned);
  }
}
