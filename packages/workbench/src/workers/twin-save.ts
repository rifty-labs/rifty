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
  const ask = async (dir: string): Promise<string | null> => {
    const report = await store.flush();
    let reason: string | null = null;
    if (report)
      reportHasFailure(report, (path, failure) => {
        if (path === dir || path.startsWith(`${dir}/`)) reason ??= failure?.message ?? 'not saved';
        return false;
      });
    return reason;
  };
  /** What of the project's own the disk does not hold; `among`: of these alone. */
  const unsaved = async (among?: ReadonlySet<string>) => {
    const paths = new Set<string>();
    const report = await store.flush();
    if (report)
      reportHasFailure(report, (path) => {
        if (!path.startsWith(prefix) && (!among || among.has(path))) paths.add(path);
        return false;
      });
    return paths;
  };
  /** One batch of `paths`; what it has refused again, by halves: a file too big for the disk refuses
   * only the half it is in, alone in the end. */
  const retry = async (
    retryReplica: NonNullable<TwinStore['retryReplica']>,
    paths: readonly string[],
  ): Promise<void> => {
    const among = new Set(paths);
    retryReplica((path) => among.has(path));
    const left = [...(await unsaved(among))];
    if (paths.length === 1) return;
    const half = Math.ceil(left.length / 2);
    for (const part of [left.slice(0, half), left.slice(half)])
      if (part.length) await retry(retryReplica, part);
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
    async refused(): Promise<void> {
      // The emptied cache first: in one batch a file too big for the disk would have it refused again.
      const left = await unsaved();
      if (store.retryReplica && left.size) await retry(store.retryReplica, [...left]);
    },
  };
}
