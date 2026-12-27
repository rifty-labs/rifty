/**
 * The callback half of `fs`'s async APIs: Node validates the callback at the call
 * (`makeCallback`, `validateFunction(cb, 'cb')`) and delivers the outcome from the
 * request's completion (`fs-io-turn.ts`).
 */
import { primordials } from '@riftydev/io';
import { asyncContext, bindFrame } from '@riftydev/io/internal';
import { invalidArgType } from '../internal/node-received.ts';
import { runNodeCallback } from './node-callback.ts';
import { sameRealmCallbacks } from './process-bootstrap-identity.ts';

export type AnyCallback = (...args: never[]) => unknown;
type Delivered = (...args: unknown[]) => unknown;

/** Node's `makeCallback`: a callback that is not a function throws at the call. */
export function cbOf(cb: unknown, name = 'cb'): AnyCallback {
  if (typeof cb !== 'function') throw invalidArgType(`"${name}" argument`, 'of type function', cb);
  return cb as AnyCallback;
}

const ErrorCtor = Error;
const { captureStackTrace } = ErrorCtor;

/** Node makes a request's error in C++ (`UVException`), with no JavaScript below it. */
function withoutFrames(error: NodeJS.ErrnoException): NodeJS.ErrnoException {
  if (error.errno === undefined) return error;
  const limit = primordials.ObjectGetOwnPropertyDescriptor(ErrorCtor, 'stackTraceLimit');
  if (limit?.writable !== true) return error;
  ErrorCtor.stackTraceLimit = 0;
  captureStackTrace(error);
  ErrorCtor.stackTraceLimit = limit.value as number;
  return error;
}

/**
 * `cb(null, value)` (`cb(null)` when `voided`; `cb(null, value, also)` for the calls that also give
 * their buffer) or `cb(error)` once `run` settles.
 */
export function deliver(
  cb: AnyCallback,
  run: Promise<unknown>,
  voided = false,
  also?: unknown,
): void {
  const owner = sameRealmCallbacks();
  const given = cb as unknown as Delivered;
  const fn = asyncContext.active ? bindFrame(given) : given;
  const callback = owner ? (...args: unknown[]) => owner.invoke(() => fn(...args)) : fn;
  // The engine's `then`: the callback runs in its own frame, not in a promise job's.
  primordials.PromisePrototypeThen(
    run,
    (value) => {
      if (voided) runNodeCallback(callback, null);
      else if (also === undefined) runNodeCallback(callback, null, value);
      else runNodeCallback(callback, null, value, also);
    },
    (error) => runNodeCallback(callback, withoutFrames(error as NodeJS.ErrnoException)),
  );
}
