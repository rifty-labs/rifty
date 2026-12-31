import type { FsSync, PersistFailureReport } from '@riftydev/vfs';
import { reportHasFailure } from '../glue/install-stamp.ts';
import type { captureTwinHost } from './no-coi-install-context.ts';

/** A disk that does not move for as long as npm waits for one request holds a program no longer. */
export const TWIN_SAVE_TIMEOUT_MS = 5 * 60_000;

/** What of the store's durability a twin's cache needs. */
export interface TwinStore {
  readonly flush: () => Promise<PersistFailureReport | undefined>;
  readonly fence?: (() => Promise<void>) | undefined;
  readonly retryReplica?: ((matches: (path: string) => boolean) => void) | undefined;
  readonly lstatSync?: FsSync['lstatSync'] | undefined;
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
  const ask = async (dir: string, wait: AbortSignal): Promise<string | null> => {
    const report = await store.flush();
    let reason: string | null = null;
    const known = new Map<string, number | undefined>();
    if (report)
      reportHasFailure(report, (path, failure, attempt) => {
        if (within(dir, path)) reason ??= failure?.message ?? 'not saved';
        else if (!path.startsWith(prefix)) known.set(path, attempt);
        return false;
      });
    if (reason === null) asked.set(dir, { known, wait, spent: false });
    return reason;
  };
  /** `ended`: five minutes from now, or `wait` aborted. */
  const limit = (wait?: AbortSignal, spent = false) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let end = () => {};
    const ended = new Promise<undefined>((resolve) => {
      end = () => resolve(undefined);
      if (spent || wait?.aborted) return end();
      timer = setTimeout(end, TWIN_SAVE_TIMEOUT_MS);
      wait?.addEventListener('abort', end);
    });
    const clear = () => {
      clearTimeout(timer);
      wait?.removeEventListener('abort', end);
    };
    return { ended, clear };
  };
  return {
    async flush(dir: string, wait: AbortSignal): Promise<string | null> {
      // `fence()` covers the writes before its call: the twin's, not what is written on beside them later.
      const landed = store.fence?.();
      // `flush()` answers for a write after 30 s though it goes on (ADR-0358): within the five minutes.
      const { ended, clear } = limit(wait);
      try {
        const first = await ask(dir, wait);
        if (first === null || wait.aborted || !landed) return first;
        const answer = await race([landed.then(() => ask(dir, wait)), ended]);
        if (answer !== undefined) return answer;
        const mine = asked.get(dir);
        if (mine) mine.spent = true;
        return first;
      } finally {
        clear();
      }
    },
    /** Writes again what the refused batch of `dir`, emptied since, took along. A batch refused again is
     * cut to its smaller files: one too big for the disk keeps only what is no smaller from it. */
    async refused(dir: string): Promise<void> {
      const { retryReplica } = store;
      const mine = asked.get(dir);
      const { ended, clear } = limit(mine?.wait, mine?.spent);
      /** The real end of what is written so far: a report's time is not a refusal. */
      const settled = () =>
        race([(store.fence?.() ?? Promise.resolve()).then(() => true), ended.then(() => false)]);
      const unsaved = async () => {
        const sizes = new Map<string, number>();
        /** Removals and directories: what a moved file was saved as goes only once the file is saved. */
        const rest: string[] = [];
        const report = await store.flush();
        if (report)
          reportHasFailure(report, (path, _failure, attempt) => {
            if (within(dir, path)) sizes.set(path, -1);
            // The same attempt still: no batch has taken the path since, the cache's neither.
            else if (
              !path.startsWith(prefix) &&
              (attempt === undefined || mine?.known.get(path) !== attempt)
            ) {
              const size = fileSize(path);
              if (size === null) rest.push(path);
              else sizes.set(path, size);
            }
            return false;
          });
        const files = [...sizes].sort((a, b) => a[1] - b[1]).map(([path]) => path);
        return { files, rest };
      };
      const fileSize = (path: string) => {
        try {
          const stat = store.lstatSync?.(path);
          return !stat || stat.isDirectory ? null : (stat.size ?? 0);
        } catch (error) {
          if (!/^(ENOENT|ENOTDIR)$/.test(String((error as { code?: unknown }).code))) throw error;
          return null;
        }
      };
      try {
        // The emptied cache first: in one batch a file too big for the disk would have it refused again.
        await settled();
        let left = await unsaved();
        if (!retryReplica) return;
        /** How many of the smallest files a refused batch had; 0: none is refused. */
        let bad = 0;
        let alone: string | undefined;
        for (let all = true; left.files.length + left.rest.length > 0; all = false) {
          const { files, rest } = left;
          const some = files.length > 0 ? files.slice(0, Math.ceil(bad / 2) || files.length) : rest;
          const batch = new Set(all ? [...files, ...rest] : some);
          retryReplica((path) => batch.has(path));
          if (!(await settled())) return;
          left = await unsaved();
          if (![...left.files, ...left.rest].some((path) => batch.has(path))) {
            bad = Math.max(0, bad - some.length);
            alone = undefined;
          } else if (all || (files.length > 0 && some.length > 1)) bad = some.length;
          else {
            // Twice: a write of the program may have shared its batch. All that is left is no smaller.
            if ((left.files[0] ?? left.rest[0]) === alone) return;
            alone = some[0];
            bad = 1;
          }
        }
      } finally {
        clear();
      }
    },
  };
}
