import type { IndexEntry } from './opfs-preload.ts';
import type { FsStat } from './stat-metadata.ts';

export function opfsStat(
  entry: IndexEntry,
  times: { readonly atime: number; readonly mtime: number },
  modeKept: boolean,
): FsStat {
  const directory = entry.kind === 'dir';
  return {
    isFile: entry.kind === 'file',
    isDirectory: directory,
    isSymbolicLink: entry.kind === 'link',
    mode: entry.mode,
    ...(modeKept ? {} : { modeKept }),
    size: directory ? 0 : entry.size,
    ...times,
    metadata: { ...entry.metadata },
    nlink: directory ? 2 + (entry.subdirs ?? 0) : 1,
  };
}
