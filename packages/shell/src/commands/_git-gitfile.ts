/** `.git` that is a file: a submodule, a linked worktree, `--separate-git-dir`. */
import { NotImplementedError } from '@riftydev/io';
import type { Vfs } from '@riftydev/vfs';
import { isAbsolute, joinPath } from '@riftydev/vfs/internal';

/** The line on stderr; git's own ends with 128 as well. */
export class GitfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitfileError';
  }
}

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

/**
 * `git init` leaves a whole repository as it is, a submodule's. That of a linked worktree has no
 * config of its own: it would be made anew, over its HEAD.
 */
export async function refuseGitfileInit(vfs: Vfs, dir: string): Promise<void> {
  const target = await gitfileTarget(vfs, dir);
  if (target === undefined) return;
  const gitdir = isAbsolute(target) ? target : joinPath(dir, target);
  if (!(await vfs.exists(joinPath(gitdir, 'config')))) throw refusal(dir, target);
}
