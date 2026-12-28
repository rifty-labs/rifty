/**
 * `AbortSignal.timeout` as Node's `lib/internal/abort_controller.js` (v24.16.0): the program's own
 * unref'd timer, which ends with the program, aborts one of the browser's signals. A signal nobody
 * holds or listens to is collected and takes its timer along: one per request leaves nothing behind.
 */
import { nodeInternals, primordials } from '@riftydev/io';
import { followedSignals } from '../internal/turn-events.ts';
import { sameRealmCallbacks } from './process-bootstrap-identity.ts';
import { publicNodeProcess } from './process-public.ts';
import { clearTimeout, setTimeout } from './timers.ts';

type Timer = ReturnType<typeof setTimeout>;

/** Browser hosts (the isolate's `AbortSignal` is Node's), before guest code: the browser's own calls. */
export function installAbortSignalTimeout(): void {
  const { AbortController, AbortSignal, DOMException } = globalThis;
  const { ReflectApply: apply, ObjectDefineProperty: define } = primordials;
  const SafeSet = primordials.SafeSet as SetConstructor;
  const captureStackTrace = primordials.ErrorCaptureStackTrace as typeof Error.captureStackTrace;
  const abort = AbortController.prototype.abort;
  const { validateUint32 } = nodeInternals('internal/validators') as {
    validateUint32(value: unknown, name: string): void;
  };
  // Node's `clearTimeoutRegistry`. Weak: a timer that ended with its program keeps nothing.
  const dropped = new primordials.SafeFinalizationRegistry<{ deref(): Timer | undefined }>(
    (timer) => clearTimeout(timer.deref()),
  );
  const own = {
    timeout(delay: number): AbortSignal {
      validateUint32(delay, 'delay');
      // `setTimeout` itself says it not: `backlog/runtime-js/timeout-delay-warnings`.
      if (delay > 0x7fffffff)
        (publicNodeProcess() as { emitWarning(text: string, type: string): void }).emitWarning(
          `${delay} does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.`,
          'TimeoutOverflowWarning',
        );
      const controller = new AbortController();
      const source = new SafeSet<AbortSignal>();
      source.add(controller.signal);
      // The browser keeps a signal that follows another while someone listens to it, as Node a timeout.
      // Below Chromium 116 nothing follows: the timer keeps each signal until it is due.
      const { any } = followedSignals;
      const signal = any ? (apply(any, AbortSignal, [source]) as AbortSignal) : controller.signal;
      const timer = (sameRealmCallbacks()?.timers.setTimeout ?? setTimeout)(() => {
        const reason = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        // Chromium gives one made by `new` no `stack`, Node each.
        captureStackTrace(reason);
        apply(abort, controller, [reason]);
      }, delay);
      timer.unref();
      dropped.register(signal, new primordials.SafeWeakRef(timer), signal);
      return signal;
    },
  };
  define(AbortSignal, 'timeout', {
    value: own.timeout,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  // What follows a timeout may be all that is left of it: its timer stays (Node's `gcPersistentSignals`).
  followedSignals.hear = (signal) => dropped.unregister(signal);
}
