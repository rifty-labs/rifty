/**
 * One tree entry onto the worktree. A regular file over a regular file is written in place (its
 * x bit set by chmod when the entry's differs); a link entry, or a file where a link stands, is
 * unlinked first and created anew (a link is never written through): `120000` a link holding the
 * blob as target, `100755` 0o777 & ~umask, `100644` 0o666 & ~umask.
 */
import { NotImplementedError } from '@riftydev/io';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs, GitStat } from './fs-adapter.ts';

/** A blob in a tree or the index, with its git mode. */
export interface BlobRef {
  filepath: string;
  oid: string;
  mode: number;
}

const decoder = new TextDecoder();

export async function writeWorktreeEntry(
  fs: GitFs['promises'],
  path: string,
  mode: number,
  blob: Uint8Array,
): Promise<void> {
  if (mode !== 0o120000 && mode !== 0o100755 && mode !== 0o100644) {
    throw new NotImplementedError('git.worktree.mode', `${mode.toString(8)} ${path}`);
  }
  const existing = await fs.lstat(path).catch(absentOnProbe);
  const link = existing !== false && existing.isSymbolicLink();
  if (mode === 0o120000) {
    if (existing !== false && !existing.isDirectory()) await fs.unlink(path);
    await fs.symlink(decoder.decode(blob), path);
    return;
  }
  const exec = mode === 0o100755;
  if (link) await fs.unlink(path);
  if (existing === false || link) {
    await fs.writeFile(path, blob, { mode: exec ? 0o777 : 0o666 });
    return;
  }
  await fs.writeFile(path, blob);
  // Default umask 0o022 (adapter's create modes).
  if (Boolean(existing.mode & 0o100) !== exec) await fs.chmod(path, exec ? 0o755 : 0o644);
}

/**
 * The stat of an entry just written; none if somebody else's content is there: another worker's
 * write gets in between any two calls. The stat comes first, so a later write differs from it.
 */
export async function statOfWritten(
  fs: GitFs['promises'],
  path: string,
  blob: Uint8Array,
): Promise<GitStat | false> {
  const stat = await fs.lstat(path).catch(absentOnProbe);
  if (stat === false || stat.isDirectory()) return false;
  if (stat.isSymbolicLink()) {
    const target = await fs.readlink(path).catch(absentOnProbe);
    return target === decoder.decode(blob) && stat;
  }
  const content = await fs.readFile(path).catch(absentOnProbe);
  if (!(content instanceof Uint8Array) || content.length !== blob.length) return false;
  return content.every((byte, at) => byte === blob[at]) && stat;
}

/** Plan removals without traversing obstructing links. Restore also replaces the blockers. */
export async function planWorktreeChanges(
  fs: GitFs['promises'],
  abs: (path: string) => string,
  target: ReadonlySet<string>,
  remove: readonly string[],
) {
  const blockers = new Set<string>();
  const unlink = new Set<string>();
  const directories = new Set<string>();
  for (const path of [...target, ...remove]) {
    let parent = '';
    let reachable = true;
    let replacingDirectory = false;
    for (const part of path.split('/').slice(0, -1)) {
      parent = parent ? `${parent}/${part}` : part;
      const entry = await fs.lstat(abs(parent)).catch(absentOnProbe);
      if (entry === false || !entry.isDirectory()) {
        if (entry && target.has(path)) blockers.add(parent);
        reachable = false;
        break;
      }
      if (target.has(parent)) replacingDirectory = true;
      if (replacingDirectory) directories.add(parent);
    }
    if (!reachable) continue;
    const entry = await fs.lstat(abs(path)).catch(absentOnProbe);
    if (!entry) continue;
    if (target.has(path)) {
      if (entry.isDirectory()) directories.add(path);
    } else if (!entry.isDirectory()) unlink.add(path);
  }

  // No recursive rm. A directory is removable only when all its entries have a planned removal.
  for (const dir of directories) {
    for (const name of await fs.readdir(abs(dir))) {
      const child = `${dir}/${name}`;
      if (!unlink.has(child) && !directories.has(child))
        throw new NotImplementedError('git.restore.untracked-obstruction', child);
    }
  }
  return { blockers, unlink, directories: [...directories].sort((a, b) => b.length - a.length) };
}
