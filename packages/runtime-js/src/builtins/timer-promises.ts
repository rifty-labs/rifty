import { resistingOnceOptions } from '@riftydev/io';
import { AbortError } from '../internal/abort-error.ts';

export interface TimerPromiseOptions {
  readonly signal?: AbortSignal;
  readonly ref?: boolean;
}

// Existing timeout and immediate gap: backlog runtime-js/signal-apis-as-node.
export function abortError(signal: AbortSignal): unknown {
  const reason = (signal as { reason?: unknown }).reason;
  if (reason !== undefined) return reason;
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

type Remove = (signal: AbortSignal, listener: () => void) => void;
function abortSubscription(signal: AbortSignal | undefined, onAbort: () => void) {
  let callback: (() => void) | undefined = onAbort;
  const listener = () => callback?.();
  return {
    listen(options: AddEventListenerOptions) {
      signal?.addEventListener('abort', listener, options);
    },
    detach(remove?: Remove) {
      if (!callback || !signal) return;
      callback = undefined;
      if (remove) remove(signal, listener);
      else signal.removeEventListener('abort', listener);
    },
  };
}

type Schedule = (
  run: () => void,
  delay: number,
  repeat: boolean,
  ref: boolean,
  retire: (remove?: Remove) => void,
) => () => void;

export function createTimerPromises(
  schedule: Schedule,
  setImmediatePromise: <T = void>(value?: T, options?: TimerPromiseOptions) => Promise<T>,
  retired: () => boolean,
) {
  function setTimeoutPromise<T = void>(
    delay = 1,
    value?: T,
    options: TimerPromiseOptions = {},
  ): Promise<T> {
    // As for a timer canceled by teardown, no resolution or rejection reaches a retired owner.
    if (retired()) return new Promise<never>(() => {});
    const { signal, ref = true } = options;
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError(signal));
        return;
      }
      const { listen, detach } = abortSubscription(signal, onAbort);
      const cancel = schedule(
        () => {
          detach();
          resolve(value as T);
        },
        delay,
        false,
        ref,
        detach,
      );
      function onAbort() {
        cancel();
        if (signal) reject(abortError(signal));
      }
      listen({ once: true });
    });
  }

  // One native interval across yields. Ticks that arrive while the consumer is busy accumulate.
  async function* setIntervalPromise<T = void>(
    delay = 1,
    value?: T,
    options: TimerPromiseOptions = {},
  ): AsyncGenerator<T> {
    if (retired()) return new Promise<never>(() => {});
    const { signal, ref = true } = options;
    if (signal?.aborted) throw new AbortError(undefined, { cause: signal.reason });
    let pending = 0;
    let wake: (() => void) | undefined;
    const { listen, detach } = abortSubscription(signal, onAbort);
    const cancel = schedule(
      () => {
        pending++;
        wake?.();
        wake = undefined;
      },
      delay,
      true,
      ref,
      (remove) => {
        pending = 0;
        detach(remove);
      },
    );
    function onAbort() {
      cancel();
      wake?.();
    }
    try {
      listen(resistingOnceOptions());
      while (!signal?.aborted) {
        if (!pending)
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        while (pending > 0) {
          pending--;
          yield value as T;
        }
      }
      throw new AbortError(undefined, { cause: signal.reason });
    } finally {
      cancel();
      detach();
    }
  }

  return {
    setTimeout: setTimeoutPromise,
    setImmediate: setImmediatePromise,
    setInterval: setIntervalPromise,
    scheduler: {
      wait(delay?: number, options: TimerPromiseOptions = {}): Promise<void> {
        return setTimeoutPromise(delay, undefined, options);
      },
      yield(): Promise<void> {
        return setImmediatePromise(undefined);
      },
    },
  };
}
