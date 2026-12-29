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

/** What the disk says of one twin's cache (ADR-0614). `prefix`: every twin's of this store. */
export function twinSave(
  store: TwinStore,
  prefix: string,
  host?: Pick<
    ReturnType<typeof captureTwinHost>,
    'setTimeout' | 'clearTimeout' | 'settle' | 'Promise'
  >,
): (dir: string, wait?: AbortSignal) => Promise<string | null> {
  const { setTimeout, clearTimeout, Promise } = host ?? globalThis;
  return async (dir, wait) => {
    // One refused batch takes along what shared it: the project's own files are written again.
    store.retryReplica?.((path) => !path.startsWith(prefix));
    const refused = async () => {
      const report = await store.flush();
      const inside = (path: string) => path === dir || path.startsWith(`${dir}/`);
      if (!report || !reportHasFailure(report, inside)) return null;
      return report.failures.find(({ path }) => inside(path))?.message ?? 'its files are not saved';
    };
    const first = await refused();
    if (first === null || !wait || wait.aborted || !store.fence) return first;
    // `flush()` answers for a write after 30 s though it goes on (ADR-0358); the fence is its real end.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    const enough = new Promise<void>((resolve) => {
      stop = resolve;
      timer = setTimeout(resolve, TWIN_SAVE_TIMEOUT_MS);
      wait.addEventListener('abort', stop);
    });
    await (host?.settle ?? Promise).race([store.fence(), enough]);
    clearTimeout(timer);
    wait.removeEventListener('abort', stop);
    return refused();
  };
}
