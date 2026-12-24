import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { IgnoreRules } from './ignore-rules.ts';
import { statusMatrix } from './status.ts';
import { gitdirOf, parentsOf } from './switch-tree.ts';

// isomorphic-git reads the rules otherwise than git: they are asked here, and it is told to add.
export async function addPath(fs: GitFs, dir: string, spec: string, force = false): Promise<void> {
  const filepath = spec === '.' ? '.' : normalizePath(spec);
  const args = { fs, dir, cache: {} };
  const parts = filepath.split('/');
  if (filepath.startsWith('/') || parts.includes('..'))
    throw new Error(`invalid git path '${spec}'`);
  if (parts.includes('.git')) return;
  let parent = dir;
  for (const part of parts.slice(0, -1)) {
    parent = joinPath(parent, part);
    const entry = await fs.promises.lstat(parent).catch(absentOnProbe);
    if (!entry) break;
    if (entry.isSymbolicLink()) throw new Error(`pathspec '${spec}' is beyond a symbolic link`);
  }
  const entry = await fs.promises.lstat(joinPath(dir, filepath)).catch(absentOnProbe);
  const index = new Set(await git.listFiles(args));
  const remove = async (paths: Iterable<string>): Promise<void> => {
    for (const path of paths) await git.remove({ ...args, filepath: path });
  };
  const stage = async (paths: readonly string[]): Promise<void> => {
    // A file goes where the index has another one in the place of its directory. Those leave first:
    // isomorphic-git's removal takes everything under the path with it.
    const above = paths.flatMap(parentsOf).filter((name) => index.has(name));
    await remove(new Set(above));
    for (const path of paths) await git.add({ ...args, filepath: path, force: true });
  };
  const directory = entry !== false && entry.isDirectory();
  // The index may have a directory that is gone.
  if (!directory && ![...index].some((path) => path.startsWith(`${filepath}/`))) {
    // Neither there nor tracked: `git.add` names it in its error.
    if (!entry)
      return index.has(filepath) ? remove([filepath]) : git.add({ ...args, filepath, force: true });
    if (!index.has(filepath) && !force) {
      const rules = new IgnoreRules({ fs, dir, gitdir: await gitdirOf(fs, dir) });
      if (await rules.cover(filepath, false)) return;
    }
    return stage([filepath]);
  }

  const rows = await statusMatrix(fs, dir, { path: filepath, ignored: force });
  await remove(rows.flatMap(([path, , workdir, staged]) => (!workdir && staged ? [path] : [])));
  await stage(rows.flatMap(([path, , workdir]) => (workdir ? [path] : [])));
}
