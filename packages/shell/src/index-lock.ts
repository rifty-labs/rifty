import { joinPath } from '@riftydev/vfs/internal';
import {
  type Repository,
  freeRepositoryTurn,
  queuedRepositoryTurn,
  repositoryName,
} from './repository-lock.ts';

/** A repository turn serializes admission. The hook must let that turn go. Only its
 * reservation survives, named by the parent index and the unique file it lends to git.
 * A dead Worker leaves no reservation, even if its file remains. */
export const prefix = (repo: Repository) => `rifty:index:${JSON.stringify(repositoryName(repo))}:`;
const main = 'index';
/** git 2.56.1's words; 2.53 has five lines that end with `remove the file manually`. */
export class IndexLocked extends Error {
  constructor(path: string) {
    super(`Unable to create '${path}.lock': File exists.

Another git process seems to be running in this repository, or the lock file may be stale`);
  }
}

export async function checkIndex(repo: Repository, parent = main, write = true) {
  const start = prefix(repo);
  const held = (await navigator.locks.query()).held ?? [];
  const ours = held.flatMap(({ name }) =>
    name?.startsWith(start) ? [name.slice(start.length)] : [],
  );
  if (write && ours.some((pair) => pair.startsWith(`${parent}:`)))
    throw new IndexLocked(joinPath(repo.root, '.git', parent));
  return parent === main || ours.some((pair) => pair.endsWith(`:${parent}`));
}

/** The owner's baseline amendment can decline; a panel operation reports the refusal. */
export const freeOwnerTurn: typeof freeRepositoryTurn = (repo, write, otherwise) =>
  freeRepositoryTurn(
    repo,
    async () => {
      try {
        await checkIndex(repo);
      } catch (e) {
        if (e instanceof IndexLocked) return otherwise;
        throw e;
      }
      return write();
    },
    otherwise,
  );

export const queuedOwnerTurn: typeof queuedRepositoryTurn = (repo, enter, signal) =>
  queuedRepositoryTurn(
    repo,
    (admit) =>
      enter((write) =>
        admit(async () => {
          await checkIndex(repo);
          return write();
        }),
      ),
    signal,
  );
