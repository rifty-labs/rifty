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

export async function initRepository(
  fs: GitFs,
  dir: string,
  branch = 'main',
): Promise<{ fresh: boolean }> {
  // ENOTDIR can mean a gitdir: pointer to an existing config.
  const fresh = await fs.promises.lstat(joinPath(dir, '.git/config')).then(
    () => false,
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return true;
      return absentOnProbe(error);
    },
  );
  if (fresh) assertNewName(branch);
  await git.init({ fs, dir, defaultBranch: branch });
  if (fresh) await tellOfDisk(fs, dir);
  return { fresh };
}
