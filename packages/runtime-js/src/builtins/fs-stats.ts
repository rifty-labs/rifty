/**
 * The ONE `fs.Stats` shape every stat-shaped surface returns — statSync/
 * lstatSync/fstatSync (+ promises/callback twins) AND `fs.watchFile` listener
 * args. Extracted from fs.ts so fs-watch.ts can reuse it without an import
 * cycle: a bespoke `StatsLike` twin drifted (number `mtime`, no `mtimeMs`, no
 * `isSymbolicLink` — review 2026-07-06); the class boundary makes the next
 * field evolve everywhere at once.
 */
import type { FsStat } from '@riftydev/vfs';
import { NotImplementedError } from '@riftydev/vfs/internal';
import { RIFTY_ACCOUNT } from './machine-identity.ts';

const isType = (stats: { readonly mode: number | bigint }, type: number): boolean =>
  (Number(stats.mode) & 0o170000) === type;

/** Node's `StatsBase`. */
abstract class StatsBase {
  declare abstract mode: number | bigint;
  declare atime: Date;
  declare mtime: Date;
  declare ctime: Date;
  declare birthtime: Date;
  isDirectory(): boolean {
    return isType(this, 0o40000);
  }
  isFile(): boolean {
    return isType(this, 0o100000);
  }
  isBlockDevice(): boolean {
    return isType(this, 0o60000);
  }
  isCharacterDevice(): boolean {
    return isType(this, 0o20000);
  }
  isSymbolicLink(): boolean {
    return isType(this, 0o120000);
  }
  isFIFO(): boolean {
    return isType(this, 0o10000);
  }
  isSocket(): boolean {
    return isType(this, 0o140000);
  }
}

export class Stats extends StatsBase {
  dev = 1;
  mode: number;
  nlink: number;
  uid: number;
  gid: number;
  rdev = 0;
  blksize = 4096;
  ino: number;
  size: number;
  blocks: number;
  atimeMs: number;
  mtimeMs: number;
  ctimeMs: number;
  birthtimeMs: number;
  /** `vs.mode`: the VFS's permission bits (the type from the kind), or a whole mode (stdio). */
  constructor(vs: FsStat) {
    super();
    const missing = !vs.isFile && !vs.isDirectory && !vs.isSymbolicLink && vs.mode === undefined;
    if (!missing && (!vs.metadata || vs.atime === undefined || vs.nlink === undefined)) {
      throw new NotImplementedError('fs.Stats.metadata', 'FsSync provider lacks entry metadata');
    }
    this.uid = missing ? 0 : RIFTY_ACCOUNT.uid;
    this.gid = missing ? 0 : RIFTY_ACCOUNT.gid;
    this.size = vs.size ?? 0;
    this.mtimeMs = vs.mtime ?? 0;
    this.atimeMs = vs.atime ?? 0;
    this.ctimeMs = vs.metadata?.ctime ?? 0;
    this.birthtimeMs = vs.metadata?.birthtime ?? 0;
    this.ino = vs.metadata?.ino ?? 0;
    const type = vs.isSymbolicLink
      ? 0o120000
      : vs.isFile
        ? 0o100000
        : vs.isDirectory
          ? 0o40000
          : vs.socket !== undefined
            ? 0o140000
            : 0;
    if (!missing && vs.mode === undefined)
      throw new NotImplementedError('fs.Stats.mode', 'FsSync provider keeps no modes');
    this.mode = missing
      ? 0
      : (vs.mode as number) & 0o170000
        ? (vs.mode as number)
        : type | (vs.mode as number);
    this.nlink = vs.nlink ?? 0;
    this.blocks = Math.ceil(this.size / 512);
    if (missing) {
      this.dev = 0;
      this.blksize = 0;
    }
  }
}

export interface StatOptions {
  bigint?: boolean;
}

/** ms (fractional) → ns, exact to the ns the ms value carries. */
export function nsOf(ms: number): bigint {
  const whole = Math.floor(ms);
  return BigInt(whole) * 1_000_000n + BigInt(Math.round((ms - whole) * 1e6));
}
// A program may replace the global's.
const HostDate = Date;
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
      Object.defineProperty(this, field, { value, writable: true });
    },
  };
}

const { keys } = Object;
type StatName = { [K in keyof Stats]: Stats[K] extends number ? K : never }[keyof Stats];
const TIMES = ['atime', 'mtime', 'ctime', 'birthtime'] as const;

/** Node's `{ bigint: true }` shape: every number field a bigint, plus `*Ns`. */
export class BigIntStats extends StatsBase {
  declare dev: bigint;
  declare mode: bigint;
  declare nlink: bigint;
  declare uid: bigint;
  declare gid: bigint;
  declare rdev: bigint;
  declare blksize: bigint;
  declare ino: bigint;
  declare size: bigint;
  declare blocks: bigint;
  declare atimeMs: bigint;
  declare mtimeMs: bigint;
  declare ctimeMs: bigint;
  declare birthtimeMs: bigint;
  declare atimeNs: bigint;
  declare mtimeNs: bigint;
  declare ctimeNs: bigint;
  declare birthtimeNs: bigint;
  constructor(s: Stats) {
    super();
    // A `Stats`' own fields in Node's order: the counts, then the four times in ms. Indexed: a program
    // may replace the array methods.
    const names = keys(s) as StatName[];
    const counts = names.length - TIMES.length;
    for (let i = 0; i < names.length; i++) {
      const name = names[i] as StatName;
      this[name] = i < counts ? BigInt(s[name]) : nsOf(s[name]) / 1_000_000n;
    }
    for (let i = 0; i < TIMES.length; i++) {
      const name = TIMES[i] as (typeof TIMES)[number];
      this[`${name}Ns`] = nsOf(s[`${name}Ms`]);
    }
  }
}
for (const name of TIMES)
  for (const { prototype } of [Stats, BigIntStats])
    Object.defineProperty(prototype, name, dateAccessor(name));

/** The one shaping step every stat surface takes after its stat succeeded. */
export function shapeStats(s: Stats, options: StatOptions | undefined): Stats | BigIntStats {
  return options?.bigint === true ? new BigIntStats(s) : s;
}

export class Dirent {
  readonly name: string;
  /**
   * Directory this entry lives in, echoing the path ARG passed to `readdir`
   * (relative stays relative); for `{ recursive: true }` it's the arg joined with
   * the subdirectory. Node v24 REMOVED the deprecated `path` alias, so it's
   * absent here too.
   */
  readonly parentPath: string;
  private readonly _isFile: boolean;
  private readonly _isDirectory: boolean;
  private readonly _isSymbolicLink: boolean;
  constructor(d: {
    name: string;
    isFile: boolean;
    isDirectory: boolean;
    isSymbolicLink?: boolean;
    parentPath: string;
  }) {
    this.name = d.name;
    this.parentPath = d.parentPath;
    this._isFile = d.isFile;
    this._isDirectory = d.isDirectory;
    this._isSymbolicLink = d.isSymbolicLink === true;
  }
  isFile(): boolean {
    return this._isFile;
  }
  isDirectory(): boolean {
    return this._isDirectory;
  }
  isSymbolicLink(): boolean {
    return this._isSymbolicLink;
  }
  isBlockDevice(): boolean {
    return false;
  }
  isCharacterDevice(): boolean {
    return false;
  }
  isFIFO(): boolean {
    return false;
  }
  isSocket(): boolean {
    return false;
  }
}
