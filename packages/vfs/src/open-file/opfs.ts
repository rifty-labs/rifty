import { VfsError } from '../errors.ts';
import type { FsSync, OpenFile } from '../fs-sync.ts';
import { type DirNode, FileNode } from '../memory-backend.ts';
import type { IndexEntry } from '../opfs-preload.ts';
import { OpenNode } from './node.ts';

/**
 * The existing entry at `at`, open (ADR-0645). While it has a name every call is the store's at
 * {@link IndexEntry.path}, write-through included; unlinked, it is a node in memory alone.
 */
export function openEntry(
  store: FsSync,
  index: ReadonlyMap<string, IndexEntry>,
  at: string,
): OpenFile {
  const entry = index.get(at) as IndexEntry;
  // Bytes never loaded (`EIO`): nothing to keep once the name goes.
  if (entry.kind === 'file') store.readFileRangeSync(at, 0, 0);
  entry.path = at;
  const path = () => {
    const now = entry.path as string;
    // Never another entry's bytes (an index read again from the disk holds new entries).
    if (index.get(now) !== entry) throw new VfsError('ENOENT', now);
    return now;
  };
  return {
    ino: entry.metadata.ino,
    pathSync: () => (entry.unlinked ? null : path()),
    readRangeSync: (position, length) =>
      entry.unlinked?.readRangeSync(position, length) ??
      store.readFileRangeSync(path(), position, length),
    writeRangeSync: (data, position) =>
      entry.unlinked?.writeRangeSync(data, position) ??
      store.writeFileRangeSync(path(), data, position),
    truncateSync(size) {
      if (entry.unlinked) return entry.unlinked.truncateSync(size);
      const bytes = new Uint8Array(size);
      bytes.set(store.readFileRangeSync(path(), 0, size));
      store.writeFileSync(path(), bytes);
    },
    statSync: () => entry.unlinked?.statSync() ?? store.statSync(path()),
    utimes: (atime, mtime) =>
      entry.unlinked ? entry.unlinked.utimes(atime, mtime) : store.utimes(path(), atime, mtime),
    chmodSync: (mode) =>
      entry.unlinked ? entry.unlinked.chmodSync(mode) : store.chmodSync(path(), mode),
    syncFile: () => (entry.unlinked ? undefined : store.syncFile(path())),
    closeSync() {},
  };
}

/** `entry`'s name goes: opened before, it is a node in memory from here on. */
export function unlinkEntry(
  entry: IndexEntry,
  bytes: Uint8Array | undefined,
  { atime, mtime }: { atime: number; mtime: number } = { atime: 0, mtime: 0 },
): void {
  if (entry.path === undefined) return;
  const { metadata, mode } = entry;
  const node: FileNode | DirNode =
    entry.kind === 'dir'
      ? { kind: 'dir', children: new Map(), sortedDirents: null, metadata, mode, atime, mtime }
      : new FileNode(bytes as Uint8Array, mtime, atime, metadata, mode);
  entry.unlinked = new OpenNode(node, () => null);
}
