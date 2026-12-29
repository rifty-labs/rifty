/**
 * The ONE `fs.Stats` shape every stat-shaped surface returns — statSync/
 * lstatSync/fstatSync (+ promises/callback twins) AND `fs.watchFile` listener
 * args. Extracted from fs.ts so fs-watch.ts can reuse it without an import
 * cycle: a bespoke `StatsLike` twin drifted (number `mtime`, no `mtimeMs`, no
 * `isSymbolicLink` — review 2026-07-06); one maker makes the next
 * field evolve everywhere at once.
 */
import type { FsStat, VfsDirent } from '@riftydev/vfs';
import { NotImplementedError } from '@riftydev/vfs/internal';
import { RIFTY_ACCOUNT } from './machine-identity.ts';

type Count = number | bigint;
interface StatsMembers<T extends Count> {
  dev: T;
  mode: T;
  nlink: T;
  uid: T;
  gid: T;
  rdev: T;
  blksize: T;
  ino: T;
  size: T;
  blocks: T;
  atimeMs: T;
  mtimeMs: T;
  ctimeMs: T;
  birthtimeMs: T;
  atime: Date;
  mtime: Date;
  ctime: Date;
  birthtime: Date;
  _checkModeProperty(type: number): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
  isBlockDevice(): boolean;
  isCharacterDevice(): boolean;
  isSymbolicLink(): boolean;
  isFIFO(): boolean;
  isSocket(): boolean;
}
export type Stats = StatsMembers<number>;
export interface BigIntStats extends StatsMembers<bigint> {
  atimeNs: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  birthtimeNs: bigint;
}

const { defineProperty, setPrototypeOf } = Object;
/** `new` alone: a program may replace what `Function.prototype` has. */
type Made<F extends (this: never, ...values: never[]) => void> = new (
  ...values: Parameters<F>
) => ThisParameterType<F>;

/** Node's are functions: a package calls them on an object of its own (`fs.Stats.prototype.constructor.call(o)`). */
function StatsBase<T extends Count>(
  this: StatsMembers<T>,
  dev: T,
  mode: T,
  nlink: T,
  uid: T,
  gid: T,
  rdev: T,
  blksize: T,
  ino: T,
  size: T,
  blocks: T,
): void {
  this.dev = dev;
  this.mode = mode;
  this.nlink = nlink;
  this.uid = uid;
  this.gid = gid;
  this.rdev = rdev;
  this.blksize = blksize;
  this.ino = ino;
  this.size = size;
  this.blocks = blocks;
}
const S_IFMT = 0o170000;
const kinds = {
  isDirectory: 0o40000,
  isFile: 0o100000,
  isBlockDevice: 0o60000,
  isCharacterDevice: 0o20000,
  isSymbolicLink: 0o120000,
  isFIFO: 0o10000,
  isSocket: 0o140000,
} as const;
for (const [name, type] of Object.entries(kinds))
  StatsBase.prototype[name] = function (this: Stats): boolean {
    return this._checkModeProperty(type);
  };

export function Stats(
  this: Stats,
  dev: number,
  mode: number,
  nlink: number,
  uid: number,
  gid: number,
  rdev: number,
  blksize: number,
  ino: number,
  size: number,
  blocks: number,
  atimeMs: number,
  mtimeMs: number,
  ctimeMs: number,
  birthtimeMs: number,
): void {
  // Its base's fields, in its order.
  this.dev = dev;
  this.mode = mode;
  this.nlink = nlink;
  this.uid = uid;
  this.gid = gid;
  this.rdev = rdev;
  this.blksize = blksize;
  this.ino = ino;
  this.size = size;
  this.blocks = blocks;
  this.atimeMs = atimeMs;
  this.mtimeMs = mtimeMs;
  this.ctimeMs = ctimeMs;
  this.birthtimeMs = birthtimeMs;
}

/** `{ bigint: true }`: every number field a bigint, plus `*Ns`. */
function BigIntStats(
  this: BigIntStats,
  dev: bigint,
  mode: bigint,
  nlink: bigint,
  uid: bigint,
  gid: bigint,
  rdev: bigint,
  blksize: bigint,
  ino: bigint,
  size: bigint,
  blocks: bigint,
  atimeNs: bigint,
  mtimeNs: bigint,
  ctimeNs: bigint,
  birthtimeNs: bigint,
): void {
  this.dev = dev;
  this.mode = mode;
  this.nlink = nlink;
  this.uid = uid;
  this.gid = gid;
  this.rdev = rdev;
  this.blksize = blksize;
  this.ino = ino;
  this.size = size;
  this.blocks = blocks;
  this.atimeMs = atimeNs / 1_000_000n;
  this.mtimeMs = mtimeNs / 1_000_000n;
  this.ctimeMs = ctimeNs / 1_000_000n;
  this.birthtimeMs = birthtimeNs / 1_000_000n;
  this.atimeNs = atimeNs;
  this.mtimeNs = mtimeNs;
  this.ctimeNs = ctimeNs;
  this.birthtimeNs = birthtimeNs;
}

// A program may replace the global's.
const HostDate = Date;
const TIMES = ['atime', 'mtime', 'ctime', 'birthtime'] as const;
function dateAccessor(field: (typeof TIMES)[number]): PropertyDescriptor {
  const ms = `${field}Ms` as const;
  return {
    enumerable: true,
    configurable: true,
    get(this: Stats | BigIntStats) {
      const value = new HostDate(Math.round(Number(this[ms])));
      this[field] = value;
      return value;
    },
    set(this: Stats | BigIntStats, value: unknown) {
      defineProperty(this, field, { value, writable: true });
    },
  };
}
for (const made of [Stats, BigIntStats]) {
  setPrototypeOf(made.prototype, StatsBase.prototype);
  setPrototypeOf(made, StatsBase);
  for (const name of TIMES) defineProperty(made.prototype, name, dateAccessor(name));
  made.prototype._checkModeProperty = function (this: Stats | BigIntStats, type: number): boolean {
    return (Number(this.mode) & S_IFMT) === type;
  };
}

/** `vs.mode`: the VFS's permission bits (the type from the kind), or a whole mode (stdio). */
export function statsOf(vs: FsStat): Stats {
  const missing = !vs.isFile && !vs.isDirectory && !vs.isSymbolicLink && vs.mode === undefined;
  if (!missing && (!vs.metadata || vs.atime === undefined || vs.nlink === undefined))
    throw new NotImplementedError('fs.Stats.metadata', 'FsSync provider lacks entry metadata');
  if (!missing && vs.mode === undefined)
    throw new NotImplementedError('fs.Stats.mode', 'FsSync provider keeps no modes');
  const type = vs.isSymbolicLink
    ? kinds.isSymbolicLink
    : vs.isFile
      ? kinds.isFile
      : vs.isDirectory
        ? kinds.isDirectory
        : vs.socket !== undefined
          ? kinds.isSocket
          : 0;
  const mode = vs.mode ?? 0;
  const size = vs.size ?? 0;
  return new (Stats as unknown as Made<typeof Stats>)(
    missing ? 0 : 1,
    missing || mode & S_IFMT ? mode : type | mode,
    vs.nlink ?? 0,
    missing ? 0 : RIFTY_ACCOUNT.uid,
    missing ? 0 : RIFTY_ACCOUNT.gid,
    0,
    missing ? 0 : 4096,
    vs.metadata?.ino ?? 0,
    size,
    Math.ceil(size / 512),
    vs.atime ?? 0,
    vs.mtime ?? 0,
    vs.metadata?.ctime ?? 0,
    vs.metadata?.birthtime ?? 0,
  );
}

export interface StatOptions {
  bigint?: boolean;
}

/** ms (fractional) → ns, exact to the ns the ms value carries. */
export function nsOf(ms: number): bigint {
  const whole = Math.floor(ms);
  return BigInt(whole) * 1_000_000n + BigInt(Math.round((ms - whole) * 1e6));
}

/** The one shaping step every stat surface takes after its stat succeeded. */
export function shapeStats(s: Stats, options: StatOptions | undefined): Stats | BigIntStats {
  if (options?.bigint !== true) return s;
  return new (BigIntStats as unknown as Made<typeof BigIntStats>)(
    BigInt(s.dev),
    BigInt(s.mode),
    BigInt(s.nlink),
    BigInt(s.uid),
    BigInt(s.gid),
    BigInt(s.rdev),
    BigInt(s.blksize),
    BigInt(s.ino),
    BigInt(s.size),
    BigInt(s.blocks),
    nsOf(s.atimeMs),
    nsOf(s.mtimeMs),
    nsOf(s.ctimeMs),
    nsOf(s.birthtimeMs),
  );
}

const kType = Symbol('type');
/** `fs.constants.UV_DIRENT_*`. */
const direntType = { unknown: 0, file: 1, dir: 2, link: 3, fifo: 4, socket: 5, char: 6, block: 7 };

export class Dirent {
  declare readonly [kType]: number;
  /**
   * @param path the directory it is in, as `readdir` was given it (`recursive`: joined with the
   * subdirectory). Node 24 has no `path` property any more.
   */
  constructor(
    readonly name: string,
    type: number,
    readonly parentPath: string,
  ) {
    (this as { [kType]: number })[kType] = type;
  }
  isDirectory(): boolean {
    return this[kType] === direntType.dir;
  }
  isFile(): boolean {
    return this[kType] === direntType.file;
  }
  isBlockDevice(): boolean {
    return this[kType] === direntType.block;
  }
  isCharacterDevice(): boolean {
    return this[kType] === direntType.char;
  }
  isSymbolicLink(): boolean {
    return this[kType] === direntType.link;
  }
  isFIFO(): boolean {
    return this[kType] === direntType.fifo;
  }
  isSocket(): boolean {
    return this[kType] === direntType.socket;
  }
}

const typeOf = (d: Pick<VfsDirent, 'isFile' | 'isDirectory' | 'isSymbolicLink'>): number => {
  if (d.isSymbolicLink) return direntType.link;
  if (d.isDirectory) return direntType.dir;
  return d.isFile ? direntType.file : direntType.unknown;
};

export const direntOf = (d: VfsDirent, parentPath: string): Dirent =>
  new Dirent(d.name, typeOf(d), parentPath);

/** `internal/fs/utils`: `fs.glob`'s entry of a path the pattern names outright. */
export class DirentFromStats extends Dirent {
  constructor(name: string, stats: Stats, parentPath: string) {
    const [isFile, isDirectory] = [stats.isFile(), stats.isDirectory()];
    super(
      name,
      typeOf({ isFile, isDirectory, isSymbolicLink: stats.isSymbolicLink() }),
      parentPath,
    );
  }
}
