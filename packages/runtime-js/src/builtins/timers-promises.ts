/**
 * Node's `node:timers/promises`: promise-returning timers. opencode imports
 * `setTimeout as sleep` (`shell/shell.ts`, several plugins/commands); pino/avvio
 * reach it transitively. AbortSignal cancellation is honoured.
 */
import { resistingOnceOptions } from '@riftydev/io';
import { AbortError } from '../internal/abort-error.ts';
import type * as Timers from './timers.ts';

type Host = Pick<
  typeof Timers,
  'setTimeout' | 'clearTimeout' | 'setImmediate' | 'clearImmediate' | 'onTimerScopeDispose'
>;

export interface TimerPromiseOptions {
  readonly signal?: AbortSignal;
  readonly ref?: boolean;
}

// Each `new AbortError` where Node has it: its stack names the caller next.
const rejected = (error: Error): Promise<never> => new Promise((_, reject) => reject(error));

export function createTimersPromises({
  setTimeout,
  clearTimeout,
  setImmediate,
  clearImmediate,
  onTimerScopeDispose,
}: Host) {
  function setTimeoutPromise<T = void>(
    delay?: number,
    value?: T,
    options: TimerPromiseOptions = {},
  ): Promise<T> {
    const { signal, ref = true } = options;
    if (signal?.aborted) return rejected(new AbortError(undefined, { cause: signal.reason }));
    return new Promise<T>((resolve, reject) => {
      let onAbort: (() => void) | undefined;
      const handle = setTimeout(() => {
        if (onAbort && signal) signal.removeEventListener('abort', onAbort);
        resolve(value as T);
      }, delay);
      if (ref === false) (handle as unknown as { unref?: () => void }).unref?.();
      if (signal) {
        onAbort = () => {
          clearTimeout(handle);
          reject(new AbortError(undefined, { cause: signal.reason }));
        };
        signal.addEventListener('abort', onAbort, resistingOnceOptions());
        const abortListener = onAbort;
        onTimerScopeDispose(handle, () => signal.removeEventListener('abort', abortListener));
      }
    });
  }

  function setImmediatePromise<T = void>(value?: T, options: TimerPromiseOptions = {}): Promise<T> {
    const { signal, ref = true } = options;
    if (signal?.aborted) return rejected(new AbortError(undefined, { cause: signal.reason }));
    return new Promise<T>((resolve, reject) => {
      let onAbort: (() => void) | undefined;
      const handle = setImmediate(() => {
        if (onAbort && signal) signal.removeEventListener('abort', onAbort);
        resolve(value as T);
      });
      if (ref === false) handle.unref();
      if (signal) {
        onAbort = () => {
          clearImmediate(handle);
          reject(new AbortError(undefined, { cause: signal.reason }));
        };
        signal.addEventListener('abort', onAbort, resistingOnceOptions());
      }
    });
  }

  async function* setIntervalPromise<T = void>(
    delay?: number,
    value?: T,
    options: TimerPromiseOptions = {},
  ): AsyncGenerator<T> {
    // Forward `ref` so `{ref:false}` opts the between-iterations timer out of
    // keepalive (Node parity); `signal` aborts the iterator.
    const { signal, ref } = options;
    while (true) {
      if (signal?.aborted) throw new AbortError(undefined, { cause: signal.reason });
      await setTimeoutPromise(delay, undefined, { signal, ref });
      yield value as T;
    }
  }

  const timersPromises = {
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

  for (const member of ['setTimeout', 'setImmediate', 'setInterval'] as const) {
    Object.defineProperty(timersPromises[member], 'name', { value: member });
  }
  return timersPromises;
}
