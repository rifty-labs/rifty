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

/** Hidden stdin has no guest error listener. The Writable can report a failed write
 * again after its callback and even after process close. Keep ownership until then. */
export function ownForwardedStdin(
  target: { once(event: 'error', listener: (error: unknown) => void): unknown },
  stop: () => void,
  fail: (error: unknown) => void = (error) => {
    throw error;
  },
): (error: unknown) => void {
  const onError = (error: unknown): void => {
    stop();
    if ((error as NodeJS.ErrnoException | null)?.code !== 'EPIPE') fail(error);
  };
  target.once('error', onError);
  return onError;
}
