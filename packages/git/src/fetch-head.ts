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

/** `line`: one, for the branch asked for; git lists the others too, as not for merge. */
export async function writeFetchHead(repo: Repo, line: string): Promise<void> {
  await repo.fs.promises.writeFile(await pathOf(repo), line);
}

export async function readFetchHead(repo: Repo): Promise<{ oid: string; description: string }> {
  const path = await pathOf(repo);
  const text = await repo.fs.promises.readFile(path, 'utf8').catch((error: unknown) => {
    if ((error as { code?: unknown }).code !== 'ENOENT') throw error;
    return '';
  });
  const [, oid, description = ''] = /^([0-9a-f]{40})\t\t(.*)/.exec(String(text)) ?? [];
  if (oid === undefined) throw new git.Errors.NotFoundError('FETCH_HEAD');
  return { oid, description };
}
