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
  /** What the project had unsaved when a twin's files were not written yet: no batch of theirs lost it. */
  const before = new Map<string, ReadonlySet<string>>();
  const ask = async (dir: string): Promise<string | null> => {
    const report = await store.flush();
    let reason: string | null = null;
    const others = new Set<string>();
    // No path asked about answers `true`: a failure then is of changes the store cannot name.
    const unnamed =
      report !== undefined &&
      reportHasFailure(report, (path, failure) => {
        if (path === dir || path.startsWith(`${dir}/`)) reason ??= failure?.message ?? 'not saved';
        else if (!path.startsWith(prefix)) others.add(path);
        return false;
      });
    if (unnamed) reason ??= 'not saved';
    if (reason === null) before.set(dir, others);
    return reason;
  };
  return {
    async flush(dir: string, wait: AbortSignal): Promise<string | null> {
      const first = await ask(dir);
      if (first === null || wait.aborted || !store.fence) return first;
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
      return ask(dir);
    },
    async refused(dir: string): Promise<void> {
      const known = before.get(dir);
      // The emptied cache first: in one batch a file too big for the disk would have it refused again.
      await store.flush();
      store.retryReplica?.((path) => !path.startsWith(prefix) && !known?.has(path));
      await store.flush();
    },
  };
}
