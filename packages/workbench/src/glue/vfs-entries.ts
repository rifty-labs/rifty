import type { FsStat, FsSync } from '@riftydev/vfs';
import { VfsError } from '@riftydev/vfs/internal';

/** `lstat` of `path`, `null` when absent. A store never follows a final link (ADR-0596). */
export function lstatOrNull(fs: FsSync, path: string): FsStat | null {
  try {
    return fs.lstatSync(path);
  } catch (error) {
    if (error instanceof VfsError && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))
      return null;
    throw error;
  }
}

export type VfsEntryKind = 'file' | 'dir' | 'link';

/** The entry's own kind (an `lstat`). */
export function entryKind(stat: FsStat): VfsEntryKind {
  return stat.isSymbolicLink === true ? 'link' : stat.isDirectory ? 'dir' : 'file';
}

/** A batch replacing a link or file before creating its children never walks
 * through that old entry, neither for namespace checks nor claim discovery. */
export function replacedParent(
  fs: FsSync,
  path: string,
  entries: ReadonlySet<string>,
): string | null {
  for (let end = path.indexOf('/', 1); end !== -1; end = path.indexOf('/', end + 1)) {
    const parent = path.slice(0, end);
    if (!entries.has(parent)) continue;
    const stat = lstatOrNull(fs, parent);
    if (stat && !stat.isDirectory) return parent;
  }
  return null;
}

/** Strictly inside `root`; both normalized. */
export function descendantOf(path: string, root: string): boolean {
  return root === '/' ? path !== '/' : path.startsWith(`${root}/`);
}
