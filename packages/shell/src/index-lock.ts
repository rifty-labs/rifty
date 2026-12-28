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
const prefix = (repo: Repository) => `rifty:index:${JSON.stringify(repositoryName(repo))}:`;
const main = 'index';
export const alternate = /^next-index-[0-9a-f-]{36}\.lock$/;
export class IndexLocked extends Error {
  constructor(path: string) {
    super(`Unable to create '${path}.lock': File exists.

Another git process seems to be running in this repository, e.g.
an editor opened by 'git commit'. Please make sure all processes
are terminated then try again. If it still fails, a git process
may have crashed in this repository earlier:
remove the file manually to continue.`);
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

/** Once per commit, inside a turn after checkIndex. The owner releases it before post-commit; an
 * abort does at once, for the hook may go on. A commit already being written holds the turn. */
export async function reserveIndex(
  repo: Repository,
  parent: string,
  name: string,
  signal?: AbortSignal,
) {
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const exited = navigator.locks.request(`${prefix(repo)}${parent}:${name}`, {}, () => {
    entered();
    return done;
  });
  signal?.addEventListener('abort', release, { once: true });
  if (signal?.aborted) release();
  await Promise.race([ready, exited]);
  return async () => {
    signal?.removeEventListener('abort', release);
    release();
    await exited;
  };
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
