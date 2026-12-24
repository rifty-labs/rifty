import { ERR_INVALID_ARG_TYPE, nodeError } from '../internal/node-validators.ts';

/** What an uncaught error meets before the process's listeners; one a process. */
export interface UncaughtHooks {
  capture: ((error: unknown) => unknown) | null;
  /** `node:domain`'s, once a program made a domain. */
  domains: {
    /** The domain a rejected promise belongs to. */
    of(promise: unknown): { emit(event: 'error', error: unknown): boolean } | null | undefined;
    /** The handlers ran: no domain of that run stays entered. */
    settle(): void;
    /** A later program of the realm begins outside every domain. */
    reset(): void;
  } | null;
}

const { assign } = Object;
const ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET = nodeError(
  Error,
  'ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET',
  () =>
    '`process.setupUncaughtExceptionCapture()` was called while a capture callback was already active',
);

/** Node's `lib/internal/process/execution.js` pair: the callback stands in for `'uncaughtException'`. */
export function defineUncaughtCapture(process: object, hooks: UncaughtHooks): void {
  assign(process, {
    setUncaughtExceptionCaptureCallback(fn: unknown): void {
      if (fn !== null) {
        if (typeof fn !== 'function')
          throw new ERR_INVALID_ARG_TYPE('fn', ['Function', 'null'], fn);
        if (hooks.capture !== null) throw new ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET();
      }
      hooks.capture = fn as UncaughtHooks['capture'];
    },
    hasUncaughtExceptionCaptureCallback: (): boolean => hooks.capture !== null,
  });
}
