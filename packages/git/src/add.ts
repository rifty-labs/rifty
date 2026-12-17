import { joinPath } from '@riftydev/vfs';
import git from 'isomorphic-git';
import type { GitFs } from './fs-adapter.ts';
import { pathspecMatch } from './pathspec.ts';

/** isomorphic-git checks ignores before its index, even for tracked edits.
 * Force only selected leaves: forcing their directory would stage ignored siblings. */
export async function addPath(
  fs: GitFs,
  dir: string,
  filepath: string,
  force = false,
): Promise<void> {
  const cache = {};
  const args = { fs, dir, cache };
  if (force) return git.add({ ...args, filepath, force });
  const tracked = await git.listFiles(args);
  if (!tracked.some((path) => pathspecMatch(path, filepath))) return git.add({ ...args, filepath });
  const entry = await fs.promises.lstat(joinPath(dir, filepath));
  if (!entry.isDirectory())
    return git.add({ ...args, filepath, force: tracked.includes(filepath) });

  const files: string[] = [];
  await git.walk({
    ...args,
    trees: [git.STAGE(), git.WORKDIR()],
    map: async (path, [stage, workdir]) => {
      if (!workdir || path === '.') return;
      if (!pathspecMatch(path, filepath)) return pathspecMatch(filepath, path) ? undefined : null;
      const type = await workdir.type();
      if (
        (!stage || (await stage.type()) !== type) &&
        (await git.isIgnored({ fs, dir, filepath: path }))
      )
        return null;
      if (type === 'blob') files.push(path);
    },
  });
  if (files.length) await git.add({ ...args, filepath: files, force: true });
}
