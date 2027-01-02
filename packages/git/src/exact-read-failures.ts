/**
 * Exact-read-failure carrier (ADR-0357). isomorphic-git catches read rejections
 * on many paths (before 1.45 in `FileSystem.read` and `readdir` themselves) and
 * goes on as if the file were absent — a storage failure (EIO/EACCES/EDQUOT)
 * becomes false history, false status, or a parentless commit. The carrier
 * latches the first non-absence rejection observed during a facade operation
 * and rethrows it — even when isomorphic-git swallowed it and "succeeded".
 * While a failure is latched, mutating fs verbs fail-stop with it: a swallowed
 * read must never seed a write (e.g. an unreadable parent ref
 * becoming a parentless commit that moves the branch). Absence stays proven:
 * ENOENT/ENOTDIR/EISDIR are POSIX probe outcomes real git treats as "not
 * here", never storage failures.
 *
 * Operations on one carrier run SERIALIZED (per-instance FIFO): a latched
 * failure belongs to exactly the operation whose window observed it — never to
 * a concurrent sibling by timing. Distinct instances stay independent.
 *
 * Each operation has an fs of its own: a Promise.all sibling it abandoned can
 * go on after the next operation starts. Its read failures stay with it, and
 * once one is latched its writes are refused.
 */
import type { GitFs } from './fs-adapter.ts';

/** POSIX probe outcomes that encode semantic absence, not storage failure. */
const ABSENCE_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

function isAbsenceProbe(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    ABSENCE_CODES.has(error.code)
  );
}

/** `EIO`, `EACCES`: a disk that fails says nothing of the name that was asked for. */
export const isDiskFailure = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && /^E[A-Z]+$/.test(String(error.code));

/** Probe catch handler: proven absence → false; a storage failure rethrows. */
export function absentOnProbe(error: unknown): false {
  if (isAbsenceProbe(error)) return false;
  throw error;
}

/** Out-of-band sentinel: `undefined`/`null` rejection VALUES keep identity. */
const NO_FAILURE = Symbol('no-failure');

interface OperationContext {
  failure: unknown;
}

export interface OperationFs {
  readonly fs: GitFs;
  /** `fs` that also latches `lstat`, for a walk. */
  statusFs(): GitFs;
}

export interface ExactReadFailureCarrier {
  /** Serves whichever operation is running; `guard` hands each operation its own. */
  readonly fs: GitFs;
  guard<T>(operation: (own: OperationFs) => Promise<T>): Promise<T>;
}

/**
 * Run every method of a facade object in the carrier guard, over the fs of its
 * own operation. Methods must be closure-based (no `this`) and keep no state
 * between calls; the cast only erases the per-method signatures — the surface
 * is structurally identical.
 */
export function guardSurface<T extends object>(
  build: (own: OperationFs) => T,
  { fs, guard }: ExactReadFailureCarrier,
): T {
  const guarded: Partial<Record<keyof T, unknown>> = {};
  for (const key of Object.keys(build({ fs, statusFs: () => fs })) as (keyof T)[]) {
    guarded[key] = (...args: unknown[]) =>
      guard((own) => (build(own)[key] as (...args: unknown[]) => Promise<unknown>)(...args));
  }
  return guarded as T;
}

export function carryExactReadFailures(base: GitFs): ExactReadFailureCarrier {
  // Single in-flight context — guard() serializes operations per instance.
  let current: OperationContext | null = null;
  // Latching into an already-settled context is harmless — guard reads only
  // its own context.
  const capture = (issuer: OperationContext | null, error: unknown): void => {
    if (isAbsenceProbe(error)) return;
    if (issuer !== null && issuer.failure === NO_FAILURE) issuer.failure = error;
  };
  const inner = base.promises;
  const makeFs = (issuer: () => OperationContext | null, latchLstat = false): GitFs => {
    const assertNoLatchedFailure = (): void => {
      const own = issuer();
      if (own !== null && own.failure !== NO_FAILURE) throw own.failure;
    };
    const checkedRead = async <T>(read: () => Promise<T>): Promise<T> => {
      const own = issuer();
      try {
        return await read();
      } catch (error) {
        capture(own, error);
        throw error;
      }
    };
    const promises: GitFs['promises'] = {
      // Verb-by-verb delegation (never a spread): prototype-carried and
      // receiver-bound GitFs implementations stay valid.
      // isomorphic-git probes readFile() with NO path at fs-capability detection.
      readFile: async (p, opts) =>
        p === undefined ? inner.readFile(p, opts) : checkedRead(() => inner.readFile(p, opts)),
      readdir: (p) => checkedRead(() => inner.readdir(p)),
      // Write verbs fail-stop on a latched READ failure only; write-direction
      // swallows inside isomorphic-git and facade catch-alls are a separate
      // axis. TODO(backlog: shell/isogit-write-failure-swallows)
      async writeFile(p, data, opts) {
        assertNoLatchedFailure();
        await inner.writeFile(p, data, opts);
      },
      sync: (p) => inner.sync?.(p),
      async unlink(p) {
        assertNoLatchedFailure();
        await inner.unlink(p);
      },
      async mkdir(p) {
        assertNoLatchedFailure();
        await inner.mkdir(p);
      },
      async rmdir(p) {
        assertNoLatchedFailure();
        await inner.rmdir(p);
      },
      stat: (p) => inner.stat(p),
      lstat: (p) => (latchLstat ? checkedRead(() => inner.lstat(p)) : inner.lstat(p)),
      readlink: (p) => inner.readlink(p),
      realpath: inner.realpath && ((p) => checkedRead(() => inner.realpath!(p))),
      async symlink(target, p) {
        assertNoLatchedFailure();
        await inner.symlink(target, p);
      },
      async chmod(p, mode) {
        assertNoLatchedFailure();
        await inner.chmod(p, mode);
      },
      async rename(from, to) {
        assertNoLatchedFailure();
        await inner.rename(from, to);
      },
    };
    return { promises };
  };
  // Per-instance FIFO: the queue key IS the carrier (one per makeGit).
  let queue: Promise<void> = Promise.resolve();
  return {
    fs: makeFs(() => current),
    guard(operation) {
      const run = queue.then(async () => {
        const context: OperationContext = { failure: NO_FAILURE };
        current = context;
        try {
          const own = () => context;
          const result = await operation({ fs: makeFs(own), statusFs: () => makeFs(own, true) });
          if (context.failure !== NO_FAILURE) throw context.failure;
          return result;
        } catch (error) {
          throw context.failure !== NO_FAILURE ? context.failure : error;
        } finally {
          current = null;
        }
      });
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}
