import { VfsError, linkAt } from './errors.ts';
import type { IndexEntry } from './opfs-preload.ts';
import type { ReplicaImage } from './opfs-replica-types.ts';
import { basenameNormalized, dirnameNormalized } from './path.ts';
import {
  DEFAULT_DIR_MODE,
  DEFAULT_FILE_MODE,
  LINK_MODE,
  PERMISSION_BITS,
  createStatMetadata,
} from './stat-metadata.ts';

const encoder = new TextEncoder();

export const dirEntry = (mode = DEFAULT_DIR_MODE): IndexEntry => ({
  path: undefined,
  unlinked: undefined,
  kind: 'dir',
  size: 0,
  mode: mode & PERMISSION_BITS,
  children: new Set(),
  metadata: createStatMetadata(),
});

/** `at`: the entry's times; 0 = read back from the disk. */
export const fileEntry = (size: number, mode = DEFAULT_FILE_MODE, at = 0): IndexEntry => ({
  path: undefined,
  unlinked: undefined,
  kind: 'file',
  size,
  mode: mode & PERMISSION_BITS,
  metadata: createStatMetadata(at),
});

export const linkEntry = (target: string): IndexEntry => ({
  path: undefined,
  unlinked: undefined,
  kind: 'link',
  size: encoder.encode(target).byteLength,
  mode: LINK_MODE,
  target,
  metadata: createStatMetadata(),
});

/** Put the newly indexed `path` (normalized) in its parent's child set, once; its dirent cache is dropped. */
export function linkChild(index: ReadonlyMap<string, IndexEntry>, path: string): void {
  const parent = index.get(dirnameNormalized(path));
  if (path === '/' || parent?.kind !== 'dir') return;
  parent.children?.add(basenameNormalized(path));
  parent.sortedDirents = null;
  if (index.get(path)?.kind === 'dir') parent.subdirs = (parent.subdirs ?? 0) + 1;
}

/** Take the still indexed `path` (normalized) out of its parent's child set, as `linkChild` put it. */
export function unlinkChild(index: ReadonlyMap<string, IndexEntry>, path: string): void {
  const parent = index.get(dirnameNormalized(path));
  if (path === '/' || parent?.kind !== 'dir') return;
  uncountChild(index, path);
  parent.children?.delete(basenameNormalized(path));
  parent.sortedDirents = null;
}

/** The still indexed `path` (normalized) leaves the index; its parent may list the name on. */
export function uncountChild(index: ReadonlyMap<string, IndexEntry>, path: string): void {
  const parent = index.get(dirnameNormalized(path));
  if (index.get(path)?.kind === 'dir' && parent?.children?.has(basenameNormalized(path)))
    parent.subdirs = (parent.subdirs ?? 0) - 1;
}

/** The index entry a stored replica image is. */
export function imageEntry(image: ReplicaImage): IndexEntry {
  if (image.kind === 'dir') return dirEntry(image.mode);
  if (image.kind === 'link') return linkEntry(image.target);
  return fileEntry(image.bytes.length, image.mode);
}

/** The replica image of an index entry (`bytes` read only for a file). */
export function entryImage(
  path: string,
  entry: IndexEntry,
  times: { readonly atime: number; readonly mtime: number },
  bytes: () => Uint8Array<ArrayBuffer>,
): ReplicaImage {
  if (entry.kind === 'link')
    return { kind: 'link', path, ...times, target: entry.target as string };
  if (entry.kind === 'dir') return { kind: 'dir', path, ...times, mode: entry.mode };
  return { kind: 'file', path, ...times, mode: entry.mode, bytes: bytes() };
}

/**
 * A miss's walk up (Node parity; mirrors `MemoryBackend.resolveStrict`): the nearest existing
 * ancestor a file is `ENOTDIR` naming `reportPath`, a link `ELINK`; a missing chain stays a miss.
 */
export function assertMissWalk(
  index: ReadonlyMap<string, IndexEntry>,
  normalized: string,
  reportPath: string,
): void {
  let p = normalized;
  while (p !== '/') {
    p = dirnameNormalized(p);
    const e = index.get(p);
    if (e) {
      if (e.kind === 'link') throw linkAt(p);
      if (e.kind !== 'dir') throw new VfsError('ENOTDIR', reportPath);
      return;
    }
  }
}

/** The entry a following call acts on: a final link is `ELINK`. */
export function followed(
  entry: IndexEntry | undefined,
  normalized: string,
): IndexEntry | undefined {
  if (entry?.kind === 'link') throw linkAt(normalized);
  return entry;
}

export { DEFAULT_FILE_MODE };

/** Adds every entry below `path` to `into`: a root deleted and there again is written whole. */
export function addBelow(
  index: ReadonlyMap<string, IndexEntry>,
  path: string,
  into: Set<string>,
): void {
  const walk = [path];
  for (const dir of walk)
    for (const name of index.get(dir)?.children ?? []) {
      const child = `${dir === '/' ? '' : dir}/${name}`;
      into.add(child);
      walk.push(child);
    }
}

/** The paths of `paths` under no other of them, and whether one is under (`self`: or at) such a root. */
export function topmost(paths: ReadonlySet<string>) {
  const roots = new Set<string>();
  const covered = (path: string, self: boolean) => {
    for (let parent = path; ; parent = dirnameNormalized(parent)) {
      if ((self || parent !== path) && roots.has(parent)) return true;
      if (parent === '/') return false;
    }
  };
  for (const path of [...paths].sort((a, b) => a.length - b.length))
    if (!covered(path, true)) roots.add(path);
  return { roots, covered };
}
