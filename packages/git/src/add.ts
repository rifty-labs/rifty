import { dirname, joinPath, normalizePath } from '@riftydev/vfs';
import git from 'isomorphic-git';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs, GitStat } from './fs-adapter.ts';
import { pathspecMatch } from './pathspec.ts';

/** Only the index can admit ignored leaves. Never force a directory into git.add. */
export async function addPath(fs: GitFs, dir: string, spec: string, force = false): Promise<void> {
  const filepath = spec === '.' ? '.' : normalizePath(spec);
  const parts = filepath.split('/');
  if (parts.includes('.git') || parts.includes('..') || filepath.startsWith('/'))
    throw new Error(`invalid git path '${spec}'`);
  let parent = dir;
  for (const part of parts.slice(0, -1)) {
    parent = joinPath(parent, part);
    const entry = await fs.promises.lstat(parent).catch(absentOnProbe);
    if (!entry) break;
    if (entry.isSymbolicLink()) throw new Error(`pathspec '${spec}' is beyond a symbolic link`);
  }

  const args = { fs, dir, cache: {} };
  const missing = new Set((await git.listFiles(args)).filter((p) => pathspecMatch(p, filepath)));
  const root = await fs.promises.lstat(joinPath(dir, filepath)).catch(absentOnProbe);
  if (!root && !missing.size) return git.add({ ...args, filepath, force });
  const parents = new Set<string>();
  for (const file of missing) {
    for (let p = dirname(file); p !== '.' && !parents.has(p); p = dirname(p)) parents.add(p);
  }
  const files: string[] = [];
  // Visit only this subtree. Finish selection before writing or settling the operation.
  async function visit(path: string, entry: GitStat): Promise<void> {
    const directory = entry.isDirectory();
    const tracked = directory ? parents.has(path) : missing.delete(path);
    if (!force && !tracked && (await git.isIgnored({ fs, dir, filepath: path }))) return;
    if (!directory) {
      files.push(path);
      return;
    }
    for (const name of await fs.promises.readdir(joinPath(dir, path))) {
      if (name === '.git') continue;
      const child = joinPath(path, name);
      await visit(child, await fs.promises.lstat(joinPath(dir, child)));
    }
  }
  if (root) await visit(filepath, root);
  if (files.length) await git.add({ ...args, filepath: files, force: true });
  for (const path of missing) await git.remove({ ...args, filepath: path });
}
