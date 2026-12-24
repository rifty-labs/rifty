/** `git init`: a new repository, or the one that is there once more. */
import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { assertNewName } from './switch-ref.ts';

/** What git finds out about the disk; isomorphic-git writes the opposite of both. */
export async function tellOfDisk(fs: GitFs, dir: string): Promise<void> {
  await git.setConfig({ fs, dir, path: 'core.ignorecase', value: 'false' });
  await git.setConfig({ fs, dir, path: 'core.filemode', value: 'true' });
}

/** `gitdir`: the repository, which a file `.git` can name elsewhere; git leaves that one as it is. */
export async function initRepository(
  fs: GitFs,
  dir: string,
  branch = 'main',
): Promise<{ fresh: boolean; gitdir: string }> {
  const io = fs.promises;
  const dotgit = joinPath(dir, '.git');
  const found = await io.stat(dotgit).catch(absentOnProbe);
  if (found !== false && found.isFile()) {
    const pointer = (await io.readFile(dotgit, 'utf8')) as string;
    const gitdir = pointer.slice('gitdir: '.length);
    // ENOENT without HEAD: it is none.
    await io.lstat(`${gitdir}/HEAD`);
    return { fresh: false, gitdir };
  }
  const fresh = (await io.lstat(`${dotgit}/config`).catch(absentOnProbe)) === false;
  if (fresh) assertNewName(branch);
  await git.init({ fs, dir, defaultBranch: branch });
  if (fresh) await tellOfDisk(fs, dir);
  return { fresh, gitdir: dotgit };
}
