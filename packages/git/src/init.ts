/** `git init`: a new repository, or the one that is there once more. */
import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { setSettings } from './repo-config.ts';
import { assertNewName } from './switch-ref.ts';

/** What git finds out about the disk; isomorphic-git writes the opposite of both. */
const DISK = [
  ['core.ignorecase', 'false'],
  ['core.filemode', 'true'],
] as const;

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
  const present = async (path: string) => (await io.lstat(path).catch(absentOnProbe)) !== false;
  // As git: no HEAD is a new repository. What is missing is made; a HEAD or config there stays.
  const fresh = !(await present(`${dotgit}/HEAD`));
  if (fresh) assertNewName(branch);
  const configured = await present(`${dotgit}/config`);
  // isomorphic-git makes nothing once `config` is there.
  await git.init({ fs, dir, defaultBranch: branch });
  for (const sub of ['objects', 'objects/info', 'objects/pack', 'refs', 'refs/heads', 'refs/tags'])
    if (!(await present(`${dotgit}/${sub}`))) await io.mkdir(`${dotgit}/${sub}`);
  if (fresh && !(await present(`${dotgit}/HEAD`)))
    await io.writeFile(`${dotgit}/HEAD`, `ref: refs/heads/${branch}\n`);
  if (!configured) await (await setSettings(fs, dir, DISK))();
  return { fresh, gitdir: dotgit };
}
