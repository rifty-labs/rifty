/**
 * Shared metadata log of the VFS mirror (ADR-0628): one owner writes, every Worker reads.
 *
 * Header (Int32 slots): `GEN` even = stable, odd = being rewritten (reset, compaction, off);
 * `HEAD` = end of committed records (stored after their bytes); `STATE` 1 = readers answer
 * locally, 0 = readers ask the owner. `STATE` changes only inside an odd `GEN`.
 *
 * Record: u8 op, u8 kind, u16 0, u32 × 3 byte lengths, then UTF-8 `path`, `stat`, `target`.
 * A generation starts with `ROOT`; `PUT` is the owner view's `lstat` (as JSON, the RPC's own
 * encoding) and a link's target; `DEL` drops a path with its subtree.
 */

export const GEN = 0;
export const HEAD = 1;
export const STATE = 2;
export const HEADER_BYTES = 16;
export const RECORD_BYTES = 16;

export const OP_ROOT = 1;
export const OP_PUT = 2;
export const OP_DEL = 3;

export const KIND_FILE = 1;
export const KIND_DIR = 2;
export const KIND_LINK = 3;

/** 8 MiB: a project with node_modules and the npm image fits several times over. */
export const DEFAULT_MIRROR_BYTES = 8 * 1024 * 1024;

/** `path` is `root` or below it. */
export function within(root: string, path: string): boolean {
  return root === '/' ? path.startsWith('/') : path === root || path.startsWith(`${root}/`);
}
