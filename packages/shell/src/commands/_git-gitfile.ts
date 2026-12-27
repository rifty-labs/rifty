/** `.git` that is a file: a submodule, a linked worktree, `--separate-git-dir`. */
import { NotImplementedError } from '@riftydev/io';
import type { Vfs } from '@riftydev/vfs';
import { VfsError, joinPath } from '@riftydev/vfs/internal';

/** The line on stderr; git's own ends with 128 as well. */
export class GitfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitfileError';
  }
}

/** For a command that needs no repository: `.git` is a file, so there is none to read. */
export const withoutRepository = (error: unknown): null => {
  if (error instanceof GitfileError) return null;
  throw error;
};

/** What the file `.git` of `dir` names, as written there; undefined where it is no file. */
async function gitfileTarget(vfs: Vfs, dir: string): Promise<string | undefined> {
  const path = joinPath(dir, '.git');
  if (!(await vfs.exists(path)) || !(await vfs.stat(path)).isFile) return undefined;
  const text = new TextDecoder().decode(await vfs.readFile(path));
  if (!text.startsWith('gitdir: '))
    throw new GitfileError(`fatal: invalid gitfile format: ${path}`);
  const target = text.slice('gitdir: '.length).replace(/[\r\n]+$/, '');
  if (target === '') throw new GitfileError(`fatal: no path in gitfile: ${path}`);
  return target;
}

const refusal = (dir: string, target: string): GitfileError => {
  const hint = `${joinPath(dir, '.git')} names the repository ${target}`;
  return new GitfileError(new NotImplementedError('git.gitfile', hint).message);
};

/**
 * git goes on in the repository the file names. rifty has no such repository, and the one further
 * up is another: a command that went on there would write to it.
 */
export async function refuseGitfile(vfs: Vfs, dir: string): Promise<void> {
  const target = await gitfileTarget(vfs, dir);
  if (target !== undefined) throw refusal(dir, target);
}

/** `git init` leaves the repository the file names as it is. */
export async function initAt<T>(vfs: Vfs, dir: string, init: () => Promise<T>): Promise<T> {
  const target = await gitfileTarget(vfs, dir);
  try {
    return await init();
  } catch (error) {
    const absent = error instanceof VfsError && ['ENOENT', 'ENOTDIR'].includes(error.code);
    throw target !== undefined && absent ? refusal(dir, target) : error;
  }
}
