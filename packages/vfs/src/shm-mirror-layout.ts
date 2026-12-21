/**
 * Shared binary layout constants and types for the Owner→Worker shared-memory
 * VFS mirror (`ShmVfsPublisher` + `ShmVfsMirrorClient`).
 */
import { VfsError } from './errors.ts';
import type { FsSync } from './fs-sync.ts';
import { DEFAULT_DIR_MODE, type FsStat } from './stat-metadata.ts';
import type { VfsDirent } from './types.ts';

/** Control header layout in `metaSab` (16 × Int32 = 64 bytes). */
export const HEADER_BYTES = 64;
export const IDX_META_GEN = 0; // even = stable, odd = compacting
export const IDX_META_HEAD = 1; // byte offset in metaSab (8-byte aligned)
export const IDX_CONTENT_GEN = 2; // even = stable, odd = resetting
export const IDX_CONTENT_HEAD = 3; // byte offset in contentSab
export const IDX_ACTIVE = 4; // 1 = active, 0 = inactive/disabled
export const IDX_SEQ = 5; // monotonic mutation count

export const OP_PUT_FILE = 1;
export const OP_PUT_DIR = 2;
export const OP_PUT_LINK = 3;
export const OP_DEL = 4;
export const OP_RENAME = 5;
export const OP_SET_META = 6;

export const FLAG_READONLY = 1;
export const FLAG_HAS_PARENT_MTIME = 2;

export const DEFAULT_SHM_META_BYTES = 8 * 1024 * 1024; // 8 MiB (~65k journal records before compaction)
export const DEFAULT_SHM_CONTENT_BYTES = 64 * 1024 * 1024; // 64 MiB content slab
/** Max single-chunk range-write size published directly into contentSab. */
export const MAX_RANGE_PUBLISH_BYTES = 512 * 1024;
/** Max file size lazily published into contentSab on first RPC read (covers pnpm.mjs & rolldown wasm). */
export const MAX_LAZY_PUBLISH_BYTES = 32 * 1024 * 1024;

export interface SharedVfsBuffers {
  readonly meta: SharedArrayBuffer;
  readonly content: SharedArrayBuffer;
}

export interface ShmVfsPublisherOptions {
  readonly metaBytes?: number;
  readonly contentBytes?: number;
}

export function align8(n: number): number {
  return (n + 7) & ~7;
}

export function lstatOrNullStore(fs: FsSync, path: string): FsStat | null {
  try {
    return fs.lstatSync(path);
  } catch (error) {
    if (error instanceof VfsError && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return null;
    }
    throw error;
  }
}

export interface MirrorFileNode {
  readonly kind: 'file';
  mode: number;
  ino: number;
  size: number;
  mtime: number;
  atime: number;
  ctime: number;
  birthtime: number;
  readonly: boolean;
  contentOffset: number;
  contentLen: number;
  cachedBytes: Uint8Array | null;
}

export interface MirrorDirNode {
  readonly kind: 'dir';
  mode: number;
  ino: number;
  mtime: number;
  atime: number;
  ctime: number;
  birthtime: number;
  readonly: boolean;
  readonly children: Map<string, MirrorNode>;
  sortedDirents: readonly VfsDirent[] | null;
}

export interface MirrorLinkNode {
  readonly kind: 'link';
  target: string;
  mode: number;
  ino: number;
  size: number;
  mtime: number;
  atime: number;
  ctime: number;
  birthtime: number;
  readonly: boolean;
}

export type MirrorNode = MirrorFileNode | MirrorDirNode | MirrorLinkNode;

const MapCtor = globalThis.Map;

export function makeMirrorDir(
  mode = DEFAULT_DIR_MODE,
  ino = 0,
  mtime = 0,
  atime = 0,
  ctime = 0,
  birthtime = 0,
  readonly = false,
): MirrorDirNode {
  return {
    kind: 'dir',
    mode,
    ino,
    mtime,
    atime,
    ctime,
    birthtime,
    readonly,
    children: new MapCtor<string, MirrorNode>(),
    sortedDirents: null,
  };
}

export function mirrorStatOf(node: MirrorNode): FsStat {
  const metadata = { ino: node.ino, birthtime: node.birthtime, ctime: node.ctime };
  if (node.kind === 'file') {
    return {
      isFile: true,
      isDirectory: false,
      isSymbolicLink: false,
      size: node.size,
      mode: node.mode,
      mtime: node.mtime,
      atime: node.atime,
      metadata,
      nlink: 1,
    };
  }
  if (node.kind === 'link') {
    return {
      isFile: false,
      isDirectory: false,
      isSymbolicLink: true,
      size: node.size,
      mode: node.mode,
      mtime: node.mtime,
      atime: node.atime,
      metadata,
      nlink: 1,
    };
  }
  let dirs = 0;
  for (const child of node.children.values()) if (child.kind === 'dir') dirs++;
  return {
    isFile: false,
    isDirectory: true,
    isSymbolicLink: false,
    size: 0,
    mode: node.mode,
    mtime: node.mtime,
    atime: node.atime,
    metadata,
    nlink: 2 + dirs,
  };
}
