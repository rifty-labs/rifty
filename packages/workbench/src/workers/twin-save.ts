import type { PersistFailureReport } from '@riftydev/vfs';
import type { ReplicaRetry } from '@riftydev/vfs/internal';
import { reportHasFailure } from '../glue/install-stamp.ts';
import type { captureTwinHost } from './no-coi-install-context.ts';

/** A disk that does not move for as long as npm waits for one request holds a program no longer. */
export const TWIN_SAVE_TIMEOUT_MS = 5 * 60_000;

/** What of the store's durability a twin's cache needs. */
export interface TwinStore {
  readonly flush: () => Promise<PersistFailureReport | undefined>;
  readonly fence?: (() => Promise<void>) | undefined;
  readonly retryReplica?: ReplicaRetry | undefined;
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
  const race = (host?.settle ?? Promise).race.bind(Promise);
  /** Of each cache: what the project had unsaved before its files were written, and how its wait goes. */
  const asked = new Map<
    string,
    { known: ReadonlyMap<string, number | undefined>; wait: AbortSignal; spent: boolean }
  >();
  const within = (dir: string, path: string) => path === dir || path.startsWith(`${dir}/`);
  /** `ended`: five minutes from now, or `wait` aborted; `over`: whether it has. */
  const limit = (wait?: AbortSignal, spent = false) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let end = () => {};
    let is = false;
    const ended = new Promise<undefined>((resolve) => {
      end = () => {
        is = true;
        resolve(undefined);
      };
      if (spent || wait?.aborted) return end();
      timer = setTimeout(end, TWIN_SAVE_TIMEOUT_MS);
      wait?.addEventListener('abort', end);
    });
    const clear = () => {
      clearTimeout(timer);
      wait?.removeEventListener('abort', end);
    };
    return { ended, over: () => is, clear };
  };
  return {
    async flush(dir: string, wait: AbortSignal): Promise<string | null> {
      // `fence()` covers the writes before its call: the twin's, not what is written on beside them later.
      const landed = store.fence?.();
      // `flush()` answers for a write after 30 s though it goes on (ADR-0358): within the five minutes.
      const { ended, over, clear } = limit(wait);
      const ask = async (): Promise<string | null> => {
        const report = await store.flush();
        let reason: string | null = null;
        const known = new Map<string, number | undefined>();
        if (report)
          reportHasFailure(report, (path, failure, loss) => {
            if (within(dir, path)) reason ??= failure?.message ?? 'not saved';
            else known.set(path, loss?.attempt);
            return false;
          });
        if (reason === null && !over()) asked.set(dir, { known, wait, spent: false });
        return reason;
      };
      try {
        const first = await ask();
        if (first === null || wait.aborted || !landed) return first;
        const answer = await race([landed.then(ask), ended]);
        if (answer !== undefined) return answer;
        const mine = asked.get(dir);
        if (mine) mine.spent = true;
        return first;
      } finally {
        clear();
      }
    },
    /** Writes again what the refused batch of `dir`, emptied since, took along: each group of the report
     * whole and once, for a batch in parts could remove what its other part has not saved. */
    async refused(dir: string): Promise<void> {
      const { retryReplica } = store;
      const mine = asked.get(dir);
      const { ended, over, clear } = limit(mine?.wait, mine?.spent);
      const settled = () => race([store.fence?.(), ended]);
      const refusedAgain = new Set<string>();
      let batch: ReadonlySet<string> = new Set();
      /** By group, the cache's own first. */
      const unsaved = async () => {
        const groups = new Map<number, string[]>();
        const report = await store.flush();
        if (report)
          reportHasFailure(report, (path, _failure, loss) => {
            const own = within(dir, path);
            // The same attempt still: no batch has taken the path since, the cache's neither.
            const known = loss && mine?.known.get(path) === loss.attempt;
            if (!own && (known || path.startsWith(prefix))) return false;
            if (batch.has(path)) refusedAgain.add(path);
            const group = own ? 0 : (loss?.group ?? 1);
            const paths = groups.get(group);
            if (paths) paths.push(path);
            else groups.set(group, [path]);
            return false;
          });
        return [...groups]
          .sort(([a], [b]) => a - b)
          .map(([, paths]) => paths)
          .filter((paths) => !paths.some((path) => refusedAgain.has(path)));
      };
      try {
        for (;;) {
          const groups = await unsaved();
          if (!retryReplica || groups.length === 0) return;
          // No time to wait for each: all go behind what the disk is at.
          const last = over();
          batch = new Set(last ? groups.flat() : groups[0]);
          // Not beside what waits, the cache's removal or a program's write: a refusal would take it along.
          const queued = retryReplica((path) => batch.has(path), !last);
          if (last) return;
          if (!queued) batch = new Set();
          await settled();
        }
      } finally {
        clear();
      }
    },
  };
}
