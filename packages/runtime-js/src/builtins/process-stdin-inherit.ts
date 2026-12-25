import type { StdinState } from '@riftydev/io';

/**
 * How a child inherits the parent's stdin. Node shares fd 0: each process reads what it reads,
 * bytes nobody reads stay for the next reader, and the parent's `process.stdin` stays untouched
 * (not flowing, not holding the parent). rifty's child reads through this hook on the parent's
 * stdin reader: one read on the child's demand, queued with the parent's own descriptor reads.
 */

// Registered: the process (pre-entry bundle) and child_process (node-entry
// bundle) are separate runtime-js copies in a production realm.
export const INHERIT_STDIN = Symbol.for('rifty.runtime-js.process-stdin-inherit.v2');

/**
 * At most `length` bytes, once the child asks; `signal` aborted: the child left, its read is
 * withdrawn and the bytes stay. `null`: input ended. Shape of the kernel's `WorkerInputSource`.
 */
export interface InheritedStdin {
  read(signal: AbortSignal, length: number): Promise<Uint8Array | null>;
  /** What a read would find now; nothing moves. */
  ready?(): StdinState | Promise<StdinState>;
  /** It is one (`/dev/null`): a poll refuses it. */
  readonly file?: true;
}

export function inheritedStdin(source: unknown): InheritedStdin | undefined {
  if ((typeof source !== 'object' || source === null) && typeof source !== 'function') {
    return undefined;
  }
  const hook = (source as { [INHERIT_STDIN]?: unknown })[INHERIT_STDIN];
  return typeof (hook as InheritedStdin | undefined)?.read === 'function'
    ? (hook as InheritedStdin)
    : undefined;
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
