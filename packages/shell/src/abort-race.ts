import { queueMicrotask } from '@riftydev/io/internal';
/** Resolved by the abort race when the foreground run is cancelled. */
export const ABORTED = Symbol('shell.aborted');

export interface AbortRace {
  /** `work`, or {@link ABORTED} once the signal fires. Settled work leaves nothing behind. */
  race<T>(work: Promise<T>): Promise<T | typeof ABORTED>;
  /** Detaches the listener: a settled run leaks nothing (ADR-0089 §83). */
  cleanup(): void;
}

export function abortRace(signal: AbortSignal): AbortRace {
  // `Promise.race` against one lasting promise would keep a reaction per command of a loop.
  const waiting = new Set<() => void>();
  const onAbort = (): void => {
    for (const abort of waiting) abort();
    waiting.clear();
  };
  signal.addEventListener('abort', onAbort, { once: true });
  return {
    race: (work) =>
      new Promise((resolve, reject) => {
        const abort = (): void => resolve(ABORTED);
        const settle =
          <V>(how: (value: V) => void) =>
          (value: V): void => {
            waiting.delete(abort);
            how(value);
          };
        work.then(settle(resolve), settle(reject));
        // Work settled before it wins.
        if (signal.aborted) queueMicrotask(abort);
        else waiting.add(abort);
      }),
    cleanup: () => signal.removeEventListener('abort', onAbort),
  };
}

/** Aborts when one of the two does (`AbortSignal.any` is above the browser floor), until left. */
export function eitherSignal(
  one: AbortSignal,
  two: AbortSignal,
): { readonly signal: AbortSignal; leave(): void } {
  const either = new AbortController();
  const heard = [one, two].map((signal) => {
    const abort = (): void => either.abort(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    return () => signal.removeEventListener('abort', abort);
  });
  return {
    signal: either.signal,
    leave: () => {
      for (const stop of heard) stop();
    },
  };
}
