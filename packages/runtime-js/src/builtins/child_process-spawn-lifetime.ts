/** `spawn`'s `timeout`, `signal`, `killSignal` (Node 24.16.0 `lib/child_process.js` `spawn`). */

import { NotImplementedError, deferTick } from '@riftydev/io';
import { AbortError } from '../internal/abort-error.ts';
import { type ChildProcess, sameRealmChild } from './child_process-child.ts';

const removeListener = globalThis.EventTarget?.prototype.removeEventListener;
const apply = Reflect.apply;

/** A signal adapter may retain the listener. Its closure must retain nothing else after exit. */
function abortRelay(run: () => void) {
  let deliver: (() => void) | undefined = run;
  return {
    listener: () => deliver?.(),
    clear: () => {
      deliver = undefined;
    },
  };
}

// A retired parent never receives public exit or close. Cancel only this
// child's deadline on its kernel exit, retaining the public cleanup path.
export function childTimeout(child: object, ms: number, run: () => void): () => void {
  const clear = clearTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    timer = undefined;
    run();
  }, ms);
  const cancel = () => {
    if (timer === undefined) return;
    clear(timer);
    timer = undefined;
  };
  sameRealmChild(child)?.handle.once('exit', cancel);
  return cancel;
}

export interface SpawnLifetimeOptions {
  readonly timeout?: unknown;
  readonly signal?: unknown;
  readonly killSignal?: unknown;
}

function invalidType(name: string, expected: string, value: unknown): TypeError {
  return Object.assign(
    new TypeError(
      `The "${name}" property must be ${expected}. Received ${value === null ? 'null' : `type ${typeof value}`}`,
    ),
    { code: 'ERR_INVALID_ARG_TYPE' },
  );
}

/** Validated before the child starts, as Node's `validateTimeout` / `validateAbortSignal`. */
export function spawnLifetime(options: SpawnLifetimeOptions): (child: ChildProcess) => void {
  const { timeout, signal, killSignal } = options;
  if (
    timeout !== undefined &&
    (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 0)
  ) {
    throw Object.assign(
      new RangeError(
        `The value of "timeout" is out of range. It must be an unsigned integer. Received ${String(timeout)}`,
      ),
      { code: 'ERR_OUT_OF_RANGE' },
    );
  }
  if (
    signal !== undefined &&
    (signal === null || typeof signal !== 'object' || !('aborted' in signal))
  ) {
    throw invalidType('options.signal', 'an instance of AbortSignal', signal);
  }
  const abort = signal as AbortSignal | undefined;
  const timed = typeof timeout === 'number' && timeout > 0;
  if (!timed && abort === undefined) return () => {};
  if (
    killSignal !== undefined &&
    killSignal !== null &&
    killSignal !== 15 &&
    (typeof killSignal !== 'string' || killSignal.toUpperCase() !== 'SIGTERM')
  ) {
    throw new NotImplementedError(
      'child_process.spawn.killSignal',
      `a timeout or abort kill with ${String(killSignal)}; rifty kills with SIGTERM`,
    );
  }
  return (child) => {
    if (timed) {
      const cancel = childTimeout(child, timeout, () => {
        try {
          child.kill('SIGTERM');
        } catch (error) {
          child.emit('error', error);
        }
      });
      child.once('exit', cancel);
    }
    if (abort === undefined) return;
    // Node's abortChildProcess: an AbortError only when the kill reached a live process.
    const same = sameRealmChild(child);
    const receiver = same?.receiver;
    const owner = receiver?.owner;
    const abortChild = (): void => {
      try {
        if (!child.kill('SIGTERM')) return;
        if (receiver) receiver.abortPending = true;
        if (!receiver?.retired())
          child.emit('error', new AbortError(undefined, { cause: abort.reason }));
      } catch (error) {
        // Node re-emits a listener throw, but a real process.exit() ends delivery.
        if (!receiver?.retired()) child.emit('error', error);
      }
    };
    const onAbort = (): void => {
      if (!receiver) abortChild();
      // Keep a forwarding signal's synchronous throw on its own root stack.
      // A foreign stack cannot report it, and a dead root still owes the kill.
      else if (!owner && (receiver.current() || receiver.retired())) receiver.run(abortChild);
      else receiver.deliverInline(abortChild);
    };
    if (abort.aborted) {
      if (receiver) receiver.abortPending = true;
      deferTick(() => {
        if (receiver && !receiver.retired()) receiver.deliverQueued(abortChild);
        else onAbort();
      });
      return;
    }
    if (!same) {
      abort.addEventListener('abort', onAbort, { once: true });
      child.once('exit', () => abort.removeEventListener('abort', onAbort));
      return;
    }
    // EventTarget calls synchronously. Admission of the reporting tick also
    // belongs to the receiver, even when an exiting sibling called abort().
    const relay = abortRelay(() => {
      if (!owner) return onAbort();
      if (same.receiver.retired()) return;
      owner.run(() => {
        try {
          abortChild();
        } catch (error) {
          deferTick(() =>
            same.receiver.deliverQueued(() => {
              throw error;
            }),
          );
        }
      });
    });
    same.handle.once('exit', () => {
      relay.clear();
      try {
        apply(removeListener, abort, ['abort', relay.listener]);
      } catch {
        // A forwarding object lacks EventTarget slots. Never call guest code here.
      }
    });
    abort.addEventListener('abort', relay.listener, { once: true });
    child.once('exit', () => {
      relay.clear();
      abort.removeEventListener('abort', relay.listener);
    });
  };
}
