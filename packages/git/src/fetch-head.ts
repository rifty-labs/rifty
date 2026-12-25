/** `.git/FETCH_HEAD`: what the last fetch brought, where no ref of its own names it. */
import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './switch-tree.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

const pathOf = async ({ fs, dir }: Repo) => joinPath(await gitdirOf(fs, dir), 'FETCH_HEAD');

/** One line, for the branch asked for; git lists the others too, as not for merge. */
export async function writeFetchHead(repo: Repo, line: string): Promise<void> {
  await repo.fs.promises.writeFile(await pathOf(repo), line);
}

export interface FetchHead {
  readonly oid: string;
  /** Not where a bare `git fetch` brought what the branch does not follow. */
  readonly forMerge: boolean;
  readonly description: string;
}

/** A line for each branch the last fetch brought, git's own too; none after a fetch that failed. */
export async function readFetchHead(repo: Repo): Promise<FetchHead[]> {
  const path = await pathOf(repo);
  const text = await repo.fs.promises.readFile(path, 'utf8').catch((error: unknown) => {
    if ((error as { code?: unknown }).code !== 'ENOENT') throw error;
    throw new git.Errors.NotFoundError('FETCH_HEAD');
  });
  const lines = String(text).matchAll(/^([0-9a-f]{40})\t(not-for-merge)?\t(.*)/gm);
  return [...lines].map(([, oid = '', mark, description = '']) => ({
    ...{ oid, description },
    forMerge: mark === undefined,
  }));
}
