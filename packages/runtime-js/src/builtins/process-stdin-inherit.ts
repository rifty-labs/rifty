/**
 * How a Worker child inherits the parent's stdin. Node shares fd 0: the child
 * reads it and the parent's `process.stdin` stays untouched (not flowing, not
 * holding the parent). rifty's child gets input through this hook on the
 * parent's stdin reader instead of a `'data'` listener, which would switch the
 * parent's stream to flowing and hold its realm past the child's close.
 */

// Registered: the process (pre-entry bundle) and child_process (node-entry
// bundle) are separate runtime-js copies in a production realm.
export const INHERIT_STDIN = Symbol.for('rifty.runtime-js.process-stdin-inherit.v1');

export interface StdinInheritor {
  data(chunk: string | Uint8Array): void;
  end(): void;
}

/** Subscribes an inheriting child; the returned function detaches it. */
export type InheritStdin = (inheritor: StdinInheritor) => () => void;

export function stdinInheritHook(source: unknown): InheritStdin | undefined {
  if ((typeof source !== 'object' || source === null) && typeof source !== 'function') {
    return undefined;
  }
  const hook = (source as { [INHERIT_STDIN]?: unknown })[INHERIT_STDIN];
  return typeof hook === 'function' ? (hook.bind(source) as InheritStdin) : undefined;
}

// A private pipe may already be ending before the child's exit reaches its caller.
// Keep the error listener even after exit. A pending write can fail after close.
export function ownForwardedStdin(
  target: {
    readonly writable: boolean;
    write(chunk: unknown, callback?: (error?: Error | null) => void): unknown;
    end(): unknown;
    once(event: 'error', listener: (error: unknown) => void): unknown;
  },
  stop: () => void,
  fail: (error: unknown) => void = (error) => {
    throw error;
  },
) {
  let stopped = false;
  const stopOnce = (): void => {
    if (stopped) return;
    stopped = true;
    stop();
  };
  let reported: unknown;
  const onError = (error: unknown): void => {
    stopOnce();
    if ((error as NodeJS.ErrnoException | null)?.code === 'EPIPE' || error === reported) return;
    reported = error;
    fail(error);
  };
  target.once('error', onError);
  return {
    write(chunk: unknown, done?: () => void): void {
      if (stopped || !target.writable) {
        stopOnce();
        done?.();
        return;
      }
      if (!done) {
        target.write(chunk);
        return;
      }
      target.write(chunk, (error) => {
        if (error) onError(error);
        done();
      });
    },
    end(): void {
      if (stopped || !target.writable) stopOnce();
      else target.end();
    },
  };
}
