/**
 * Session-local identity and creation/change clocks owned by a VFS entry.
 *
 * Checked statically by `tools/checks/primordials-only.mjs`: every VFS inode
 * metadata record is a fast-mode null-prototype instance so guest accessors on
 * `Object.prototype` can never intercept `ino`, `birthtime`, or `ctime`.
 */
export interface StatMetadata {
  readonly ino: number;
  readonly birthtime: number;
  ctime: number;
}

function capturePrimordials() {
  const {
    Date: { now: DateNow },
    Object: { freeze: ObjectFreeze, setPrototypeOf: ObjectSetPrototypeOf },
  } = globalThis;
  return { DateNow, ObjectFreeze, ObjectSetPrototypeOf };
}
const P = capturePrimordials();

class StatMeta implements StatMetadata {
  #brand = true;
  constructor(
    readonly ino: number,
    readonly birthtime: number,
    public ctime: number,
  ) {
    void this.#brand;
  }
  static is(value: unknown): value is StatMeta {
    return value !== null && typeof value === 'object' && #brand in value;
  }
}
P.ObjectSetPrototypeOf(StatMeta.prototype, null);
P.ObjectFreeze(StatMeta.prototype);
const checkStatMeta = StatMeta.is;

export function isStatMetadata(value: unknown): value is StatMetadata {
  return checkStatMeta(value);
}

let nextInode = 1;
export function createStatMetadata(now = P.DateNow()): StatMetadata {
  return new StatMeta(nextInode++, now, now);
}

export function cloneStatMetadata(ino: number, birthtime: number, ctime: number): StatMetadata {
  return new StatMeta(ino, birthtime, ctime);
}

/** Linux create modes under the default umask 0o022; a link is always 0o777. */
export const DEFAULT_FILE_MODE = 0o644;
export const DEFAULT_DIR_MODE = 0o755;
export const LINK_MODE = 0o777;
/** Permission bits a node keeps (`chmod` masks to these, as Linux). */
export const PERMISSION_BITS = 0o7777;
/** Links one walk follows before ELOOP (Linux MAXSYMLINKS). */
export const LINK_HOPS = 40;

export interface FsStat {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  /** `lstat` of a link; absent = false. */
  readonly isSymbolicLink?: boolean;
  /** Of a path socket alone (ADR-0660): which one. */
  readonly socket?: string;
  /** Permission bits (no type bits); absent from a provider that keeps none. */
  readonly mode?: number;
  /**
   * `false`: `mode` lives in memory, a reload drops it (the OPFS per-file layout, compat fs.md), so
   * `which` and `command -v` search as a start does, not by its execute bit; absent: kept. Goes when
   * that layout stores modes (`backlog/vfs/opfs-files-layout-modes-links`). Not in a guest's `Stats`.
   */
  readonly modeKept?: false;
  readonly size?: number;
  readonly mtime?: number;
  readonly atime?: number;
  readonly metadata?: StatMetadata;
  readonly nlink?: number;
}
