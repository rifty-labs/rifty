/**
 * `AbortSignal.timeout` as Node's `lib/internal/abort_controller.js` (v24.16.0): the program's own
 * unref'd timer, which ends with the program, aborts one of the browser's signals. A signal nobody
 * holds or listens to is collected and takes its timer along: one per request leaves nothing behind.
 */
import { primordials } from '@riftydev/io';
import { invalidArgType, outOfRange } from '../internal/node-received.ts';
import { followedSignals } from '../internal/turn-events.ts';
import { publicNodeProcess } from './process-public.ts';
import { clearTimeout, setTimeout } from './timers.ts';

type Timer = ReturnType<typeof setTimeout>;

/** Browser hosts (the isolate's `AbortSignal` is Node's), before guest code: the browser's own calls. */
export function installAbortSignalTimeout(): void {
  const { AbortController, AbortSignal, DOMException } = globalThis;
  const { ReflectApply: apply, ObjectDefineProperty: define } = primordials;
  const SafeSet = primordials.SafeSet as SetConstructor;
  const abort = AbortController.prototype.abort;
  const controllers = new primordials.SafeWeakMap<object, AbortController>();
  /** Node's `clearTimeoutRegistry`. */
  const dropped = new primordials.SafeFinalizationRegistry<Timer>((timer) => clearTimeout(timer));
  const own = {
    timeout(delay: number): AbortSignal {
      if (typeof delay !== 'number')
        throw invalidArgType('"delay" argument', 'of type number', delay);
      if (!primordials.NumberIsInteger(delay)) throw outOfRange('delay', 'an integer', delay);
      if (delay < 0 || delay > 0xffffffff)
        throw outOfRange('delay', '>= 0 && <= 4294967295', delay);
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
      const timer = setTimeout(() => {
        dropped.unregister(controller);
        const reason = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        apply(abort, controller, [reason]);
      }, delay);
      timer.unref();
      dropped.register(signal, timer, controller);
      controllers.set(signal, controller);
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
  followedSignals.hear = (signal) => {
    const controller = controllers.get(signal as object);
    if (controller !== undefined) dropped.unregister(controller);
  };
}
