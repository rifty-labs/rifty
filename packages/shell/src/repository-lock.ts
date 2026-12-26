/**
 * One git writes a repository at a time. It reads the index or the config and writes it back over
 * many filesystem calls, and two children of a program, a child and the terminal, or a child and
 * the host's own git client do it at once; the owner's mutation queue orders single calls only.
 * git's answer is `.git/index.lock`, a file: here a realm ends without a chance to remove it, and
 * the owner would publish it as a change of the project. A Web Lock spans the realms of a page and
 * goes with its realm. The next writer waits, where git refuses it at once.
 */
import type { FsSync } from '@riftydev/vfs';
import { joinPath, linkView } from '@riftydev/vfs/internal';

/** Past Chromium's 2 s for a terminated Worker, whose lock is held until it is gone. */
const WAIT_MS = 5000;

let scope = (): string => '';
/**
 * What tells this realm's repositories from another page's at the same path: Web Locks are the
 * origin's. A Workbench needs none, an origin has one.
 */
export function setRepositoryLockScope(id: () => string): void {
  scope = id;
}
const lockName = (gitDir: string): string => `rifty:git:${scope()}:${gitDir}`;

/** The worktree's root as the guest's filesystem names it. */
export interface Repository {
  readonly fileSystem: FsSync;
  readonly root: string;
}

/** The one address every writer gives a repository: the physical path of its `.git`. */
function gitDirOf({ fileSystem, root }: Repository): string {
  const fs = linkView(fileSystem);
  const gitDir = joinPath(root, '.git');
  return fs.existsSync(gitDir) ? fs.realpathSync(gitDir) : gitDir;
}

export class RepositoryBusyError extends Error {
  constructor(gitDir: string) {
    super(
      `waited ${WAIT_MS / 1000} s for another git process that writes '${gitDir}'; try again when it ends`,
    );
    this.name = 'RepositoryBusyError';
  }
}

export async function repositoryTurn<T>(
  repository: Repository,
  write: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const gitDir = gitDirOf(repository);
  const wait = new AbortController();
  const leave = () => wait.abort();
  const timer = setTimeout(leave, WAIT_MS);
  signal?.addEventListener('abort', leave, { once: true });
  if (signal?.aborted) leave();
  const settle = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', leave);
  };
  let started = false;
  try {
    return await navigator.locks.request(lockName(gitDir), { signal: wait.signal }, async () => {
      started = true;
      settle();
      return await write();
    });
  } catch (error) {
    if (started || signal?.aborted || !wait.signal.aborted) throw error;
    throw new RepositoryBusyError(gitDir);
  } finally {
    settle();
  }
}

/** For a writer that can do without: `otherwise` when another one writes. */
export async function freeRepositoryTurn<T, R>(
  repository: Repository,
  write: () => Promise<T>,
  otherwise: R,
): Promise<T | R> {
  const name = lockName(gitDirOf(repository));
  return await navigator.locks.request(name, { ifAvailable: true }, async (lock) =>
    lock === null ? otherwise : await write(),
  );
}

/**
 * `COMMIT_EDITMSG` is one file for all commits, and a hook has it outside the turn. The result lets
 * it go; none when another commit has it.
 */
export const takeMessageFile = (repository: Repository): Promise<(() => void) | undefined> =>
  new Promise((resolve, reject) => {
    navigator.locks
      .request(`${lockName(gitDirOf(repository))}:message`, { ifAvailable: true }, (lock) =>
        lock ? new Promise<void>((free) => resolve(free)) : resolve(undefined),
      )
      .catch(reject);
  });

const BUSY = Symbol('busy');

/**
 * A turn for a writer that `enter` runs inside the owner's mutation queue. It never waits there:
 * the other writer's calls go through the same queue. It leaves, waits, and enters with the lock.
 * Nor may anything else in that queue wait for a child's git: the child writes through it.
 */
export async function queuedRepositoryTurn<T>(
  repository: Repository,
  enter: <R>(admit: (write: () => Promise<T>) => Promise<T | R>) => Promise<T | R>,
  signal?: AbortSignal,
): Promise<T> {
  const first = await enter<typeof BUSY>((write) => freeRepositoryTurn(repository, write, BUSY));
  if (first !== BUSY) return first;
  return repositoryTurn(repository, () => enter<never>((write) => write()), signal);
}
