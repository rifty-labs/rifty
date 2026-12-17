import { dirname, joinPath, normalizePath } from '@riftydev/vfs';
import ignore, { type Ignore } from 'ignore';
import git from 'isomorphic-git';
import { GitConfigManager, GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { PathspecError } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs, GitStat } from './fs-adapter.ts';
import { pathspecMatch } from './pathspec.ts';

export interface AddOptions {
  force?: boolean;
  /** Update indexed paths only (git add -u). */
  update?: boolean;
}

// GitIgnoreManager drops the trailing slash for nested directory rules.
export async function isIgnoredForAdd(
  fs: GitFs,
  dir: string,
  spec: string,
  directory: boolean,
): Promise<boolean> {
  const path = spec === '.' ? '.' : normalizePath(spec);
  if (path === '.') return false;
  const parts = path.split('/');
  const scopes: Ignore[] = [];
  // A rule below an excluded parent cannot re-include its children.
  for (let depth = 0; depth < parts.length; depth++) {
    const file = joinPath(dir, ...parts.slice(0, depth), '.gitignore');
    const rules = await fs.promises.readFile(file, 'utf8').catch(absentOnProbe);
    const text = rules instanceof Uint8Array ? new TextDecoder().decode(rules) : rules;
    scopes.push(ignore({ ignorecase: false }).add(text || ''));
    const suffix = directory || depth < parts.length - 1 ? '/' : '';
    for (let i = depth; i >= 0; i--) {
      const relative = parts.slice(i, depth + 1).join('/');
      const match = scopes[i]?.test(relative + suffix);
      if (match?.ignored) return true;
      if (match?.unignored) break;
    }
  }
  return false;
}

// worktreeLinksAsLeaves supplies an already resolved pointer, including physical link/.. paths.
async function indexDirectory(fs: GitFs, dir: string): Promise<string> {
  const dotgit = joinPath(dir, '.git');
  if (!(await fs.promises.stat(dotgit)).isFile()) return dotgit;
  const pointer = await fs.promises.readFile(dotgit, 'utf8');
  if (typeof pointer !== 'string' || !pointer.startsWith('gitdir: '))
    throw new Error('Invalid gitdir file');
  return pointer.slice(8);
}

/** Publish the selected additions and deletions together, including file/directory replacements. */
export async function addPath(
  fs: GitFs,
  dir: string,
  spec: string,
  { force, update }: AddOptions,
): Promise<void> {
  const directoryOnly = spec.endsWith('/') || spec.endsWith('/.');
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

  const gitdir = await indexDirectory(fs, dir);
  const io = new FileSystem(fs);
  // FileSystem.write retries every failure after mkdir. The index directory already exists.
  io.write = (path, bytes) => fs.promises.writeFile(path, bytes);
  await GitIndexManager.acquire({ fs: io, gitdir, cache: {} }, async (stage) => {
    const index: string[] = stage.entries.map(({ path }) => path);
    const missing = new Set(
      index.filter((p) => (!directoryOnly || p !== filepath) && pathspecMatch(p, filepath)),
    );
    if (update && !missing.size) return;
    const root = await fs.promises.lstat(joinPath(dir, filepath)).catch(absentOnProbe);
    if (directoryOnly && root && root.isSymbolicLink())
      throw new Error(`pathspec '${spec}' is beyond a symbolic link`);
    if (directoryOnly && (!root || !root.isDirectory()) && !missing.size)
      throw new PathspecError(spec);
    if (!root && !missing.size) {
      if (!force && (await isIgnoredForAdd(fs, dir, filepath, false))) return;
      throw new git.Errors.NotFoundError(filepath);
    }
    const parents = new Set<string>();
    for (const file of missing) {
      for (let p = dirname(file); p !== '.' && !parents.has(p); p = dirname(p)) parents.add(p);
    }
    const files = new Map<string, GitStat>();
    // Visit only this subtree. Finish selection before writing or settling the operation.
    async function visit(path: string, entry: GitStat): Promise<void> {
      const directory = entry.isDirectory();
      const tracked = directory ? parents.has(path) : missing.delete(path);
      if (
        path !== '.' &&
        !tracked &&
        (update || (!force && (await isIgnoredForAdd(fs, dir, path, directory))))
      )
        return;
      if (!directory) {
        files.set(path, entry);
        return;
      }
      for (const name of await fs.promises.readdir(joinPath(dir, path))) {
        if (name === '.git') continue;
        const child = joinPath(path, name);
        if (update && !missing.has(child) && !parents.has(child)) continue;
        await visit(child, await fs.promises.lstat(joinPath(dir, child)));
      }
    }
    if (root && (!directoryOnly || root.isDirectory())) await visit(filepath, root);
    if (files.size) {
      // An explicit descendant can replace an indexed file outside the selected subtree.
      const ancestor = index.find(
        (path) => (directoryOnly && filepath === path) || filepath.startsWith(`${path}/`),
      );
      if (ancestor) missing.add(ancestor);
    }
    for (const filepath of missing) stage.delete({ filepath });
    if (!files.size) return;

    const config = await GitConfigManager.get({ fs: io, gitdir });
    const autocrlf = await config.get('core.autocrlf');
    for (const [filepath, stats] of files) {
      const path = joinPath(dir, filepath);
      const blob = stats.isSymbolicLink()
        ? await io.readlink(path)
        : await io.read(path, { autocrlf });
      if (!blob || typeof blob === 'string') throw new git.Errors.NotFoundError(filepath);
      const oid = await git.writeBlob({ fs, gitdir, blob });
      stage.insert({ filepath, stats, oid });
    }
  });
}
