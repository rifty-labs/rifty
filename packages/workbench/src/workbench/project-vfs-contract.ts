/** Dirs never walked into a snapshot — heavy or derived, not user project source. */
export const SNAPSHOT_EXCLUDE_DIRS: readonly string[] = ['node_modules', '.git', 'dist'];

/** Files at/under this many bytes ship their content; larger send size only. */
export const SNAPSHOT_MAX_CONTENT_BYTES = 128 * 1024;

/** Fresh nonce for one owner lifetime. Consumers compare it; they never parse it. */
export type OwnerEpoch = string;

/** Monotonic within one {@link OwnerEpoch}. */
export type TreeRevision = number;

/** Opaque token for one path state. Equality is its only supported operation. */
export type PathVersion = string;

/** Minimal owner identity carried by every reflected state frame. */
export interface OwnerVfsRevisionFrame {
  readonly ownerEpoch: OwnerEpoch;
  readonly treeRevision: TreeRevision;
}

/** One node of the project tree. Dirs carry no content; files may carry bytes; a link its target. */
export interface VfsSnapshotEntry {
  readonly path: string;
  readonly kind: 'file' | 'dir' | 'link';
  /** A link's: UTF-8 bytes of its target. */
  readonly size: number;
  /** Opaque owner-issued identity; content/size are never used as identity. */
  readonly version: PathVersion;
  /** Present for files small enough to inline. */
  readonly content?: Uint8Array;
  /** Only valid reason for an owner-certified file to omit its bytes. */
  readonly contentOmitted?: 'size-cap';
  /** A link's target, verbatim (ADR-0596). */
  readonly target?: string;
}

/** A full-tree replace frame. The receiver swaps its store wholesale per frame. */
export interface VfsSnapshotFrame extends OwnerVfsRevisionFrame {
  readonly type: 'snapshot';
  readonly root: string;
  readonly entries: readonly VfsSnapshotEntry[];
  /** True when an excluded `node_modules` exists under root. */
  readonly nodeModulesPresent: boolean;
}

/** One ordinary file, link or empty directory (ADR-0741) and its existing directory ancestors, outermost
 * first (ADR-0611). */
export interface VfsFileUpdate extends OwnerVfsRevisionFrame {
  readonly type: 'file-update';
  readonly root: string;
  readonly entries: readonly VfsSnapshotEntry[];
}

/**
 * Existing visible directory ancestors whose versions changed beneath excluded dirs.
 * None for a removal or move beneath one at the root: its facts alone (ADR-0741).
 */
export interface VfsDirVersionsUpdate extends OwnerVfsRevisionFrame {
  readonly type: 'dir-versions';
  readonly root: string;
  readonly entries: readonly VfsSnapshotEntry[];
}

/** Visible ancestors for a strict descendant of an excluded directory, outermost first. */
export function excludedPathAncestors(root: string, path: string): string[] | null {
  if (!path.startsWith(`${root}/`)) return null;
  const ancestors: string[] = [];
  let parent = root;
  const parts = path.slice(root.length + 1).split('/');
  for (const name of parts.slice(0, -1)) {
    if (SNAPSHOT_EXCLUDE_DIRS.includes(name)) return ancestors;
    parent = `${parent}/${name}`;
    ancestors.push(parent);
  }
  return null;
}
