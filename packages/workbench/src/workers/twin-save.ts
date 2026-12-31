import type { PersistFailureReport } from '@riftydev/vfs';
import { reportHasFailure } from '../glue/install-stamp.ts';
import type { captureTwinHost } from './no-coi-install-context.ts';

/** A disk that does not move for as long as npm waits for one request holds a program no longer. */
export const TWIN_SAVE_TIMEOUT_MS = 5 * 60_000;

/** What of the store's durability a twin's cache needs. */
export interface TwinStore {
  readonly flush: () => Promise<PersistFailureReport | undefined>;
  readonly fence?: (() => Promise<void>) | undefined;
  readonly retryReplica?: ((matches: (path: string) => boolean) => void) | undefined;
}

/** The disk's side of twin delivery (ADR-0614). `prefix`: every twin's cache of this store. */
export function twinSave(
  store: TwinStore,
  prefix: string,
  host?: Pick<
    ReturnType<typeof captureTwinHost>,
    'setTimeout' | 'clearTimeout' | 'settle' | 'Promise'
  >,
) {
  const { setTimeout, clearTimeout, Promise } = host ?? globalThis;
  /** What the project had unsaved when a twin's files were not written yet, by the attempt that failed. */
  const before = new Map<string, ReadonlyMap<string, number | undefined>>();
  const ask = async (dir: string): Promise<string | null> => {
    const report = await store.flush();
    let reason: string | null = null;
    const others = new Map<string, number | undefined>();
    if (report)
      reportHasFailure(report, (path, failure, attempt) => {
        if (path === dir || path.startsWith(`${dir}/`)) reason ??= failure?.message ?? 'not saved';
        else if (!path.startsWith(prefix)) others.set(path, attempt);
        return false;
      });
    if (reason === null) before.set(dir, others);
    return reason;
  };
  return {
    async flush(dir: string, wait: AbortSignal): Promise<string | null> {
      // `fence()` covers the writes before its call: the twin's, not what is written on beside them later.
      const landed = store.fence?.();
      // `flush()` answers for a write after 30 s though it goes on (ADR-0358): within the five minutes.
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stop = () => {};
      const enough = new Promise<undefined>((resolve) => {
        stop = () => resolve(undefined);
        timer = setTimeout(stop, TWIN_SAVE_TIMEOUT_MS);
        wait.addEventListener('abort', stop);
      });
      try {
        const first = await ask(dir);
        if (first === null || wait.aborted || !landed) return first;
        const asked = await (host?.settle ?? Promise).race([landed.then(() => ask(dir)), enough]);
        return asked === undefined ? first : asked;
      } finally {
        clearTimeout(timer);
        wait.removeEventListener('abort', stop);
      }
    },
    async refused(dir: string): Promise<void> {
      const known = before.get(dir);
      // The emptied cache first: in one batch a file too big for the disk would have it refused again.
      await store.flush();
      store.retryReplica?.((path) => !path.startsWith(prefix) && !known?.has(path));
      const report = await store.flush();
      // Refused before, and lost once more since: pending then, or written again. In a batch of their
      // own, for one of them may be too big for the disk still.
      const again = new Set<string>();
      if (known && report)
        reportHasFailure(report, (path, _failure, attempt) => {
          if (known.has(path) && known.get(path) !== attempt) again.add(path);
          return false;
        });
      if (again.size === 0) return;
      store.retryReplica?.((path) => again.has(path));
      await store.flush();
    },
  };
}
