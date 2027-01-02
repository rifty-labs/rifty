/**
 * VFS→isomorphic-git filesystem adapter. Exposes a rifty namespace as the
 * `fs` object isomorphic-git expects (a `.promises` API).
 *
 * Over an {@link FsSync} namespace view only (ADR-0596): links and permission bits are carried —
 * `lstat` reports a link (`120000`, blob = target), `stat`/`lstat` give the real mode,
 * `symlink`/`chmod`/`writeFile({ mode })` write them. An async `Vfs` has no `lstat`,
 * so it is not accepted (it would stage every file 100644 and checkout without the x bit).
 *
 * `ino` is derived from the file's mtime (the VFS has no inode concept). This is
 * load-bearing for change-detection: isomorphic-git's racy-clean index shortcut
 * (`compareStats`) compares mtime only at SECOND granularity but compares `ino`
 * EXACTLY — so deriving `ino` from the full-precision mtime makes a sub-second
 * content edit visible (paired with the VFS's strictly-monotonic write mtime),
 * instead of being silently trusted as unchanged. See ADR-0167 +
 * packages/vfs/src/mtime-monotonic.test.ts.
 */
import { NotImplementedError } from '@riftydev/io';
import type { FsStat, FsSync } from '@riftydev/vfs';
import { basename, dirname, joinPath, normalizePath } from '@riftydev/vfs/internal';
import { absentOnProbe } from './exact-read-failures.ts';

/** Stat shape isomorphic-git consumes — POSIX fields + Node-style methods. */
export interface GitStat {
  type: 'file' | 'dir' | 'symlink';
  mode: number;
  size: number;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  uid: number;
  gid: number;
  dev: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

/** The `fs` object isomorphic-git binds to (`.promises` API only). */
export interface GitFs {
  readonly commandConfig?: string;
  /** HOME and PWD of the command: `~/` and a link to the worktree in `[include]` paths. */
  readonly home?: string;
  readonly pwd?: string;
  /** Where `promises` shows another `.git/config`, or other line ends: the fs with the file itself. */
  readonly unshown?: GitFs;
  promises: {
    // Node's fs.readFile accepts the encoding as EITHER a string (`'utf8'`) or an
    // options object (`{ encoding: 'utf8' }`); isomorphic-git's gitignore manager
    // uses the string form, so both must be honored (else ignore rules silently
    // never parse → `.gitignore` is ignored). See readFile impl below.
    readFile(p: string, opts?: { encoding?: 'utf8' } | 'utf8'): Promise<Uint8Array | string>;
    /** `opts`: Node's — an encoding string or `{ mode?, encoding? }`. */
    writeFile(p: string, data: Uint8Array | string, opts?: unknown): Promise<void>;
    /** Persistent mirrors report earlier failed saves and order this path before subsequent writes. */
    sync?(p: string): Promise<void> | undefined;
    unlink(p: string): Promise<void>;
    readdir(p: string): Promise<string[]>;
    mkdir(p: string): Promise<void>;
    rmdir(p: string): Promise<void>;
    stat(p: string): Promise<GitStat>;
    lstat(p: string): Promise<GitStat>;
    realpath?(p: string): Promise<string>;
    readlink(p: string): Promise<string>;
    symlink(target: string, p: string): Promise<void>;
    chmod(p: string, mode: number): Promise<void>;
    rename(from: string, to: string): Promise<void>;
  };
}

const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;
/** git creates with 0o666/0o777 & ~umask; the default umask (`umask` → 0022). */
const UMASK = 0o022;

function makeError(message: string, code: string): Error & { code: string } {
  const e = new Error(message) as Error & { code: string };
  e.code = code;
  return e;
}

const MAX_UINT32 = 2 ** 32;

/** ino derived from mtime — changes whenever content is (over)written. */
function mtimeToIno(mtime: number): number {
  return Math.floor(mtime) % MAX_UINT32;
}

/**
 * git's file mode: owner x → 755, else 644 (probe, git 2.43: `chmod 654 f; git add f` → 100644;
 * `chmod 744` → 100755). isomorphic-git's `normalizeMode` takes any x bit, so others' x is dropped.
 */
function gitPermissions(mode: number): number {
  return mode & 0o100 ? mode : mode & ~0o111;
}

function syncGitStat(s: FsStat, p: string): GitStat {
  if (s.mtime === undefined || s.size === undefined) {
    throw new Error(`filesystem stat lacks size or mtime: ${p}`);
  }
  const link = s.isSymbolicLink === true;
  const isDir = !link && s.isDirectory;
  const perm = s.mode ?? (isDir ? 0o755 : 0o644);
  const mode = link ? S_IFLNK | perm : isDir ? S_IFDIR | perm : S_IFREG | gitPermissions(perm);
  const mtime = s.mtime;
  return {
    type: link ? 'symlink' : isDir ? 'dir' : 'file',
    mode,
    size: s.size,
    ino: mtimeToIno(mtime),
    mtimeMs: mtime,
    ctimeMs: s.metadata?.ctime ?? mtime,
    uid: 0,
    gid: 0,
    dev: 0,
    isFile: () => !link && !isDir && s.socket === undefined,
    isDirectory: () => isDir,
    isSymbolicLink: () => link,
  };
}

/** Run a sync call as the promise verb isomorphic-git awaits (a VfsError keeps its `code`). */
const later = <T>(call: () => T): Promise<T> => {
  try {
    return Promise.resolve(call());
  } catch (error) {
    return Promise.reject(error);
  }
};

const encoder = new TextEncoder();

/** Node `writeFile`'s `{ mode }` option, when given. */
function createMode(opts: unknown): number | undefined {
  if (typeof opts !== 'object' || opts === null || !('mode' in opts)) return undefined;
  return typeof opts.mode === 'number' ? opts.mode : undefined;
}

/** Node `writeFile`'s `{ flag: 'wx' }` (`O_CREAT | O_EXCL`): any entry there, a link too, is `EEXIST`. */
function exclusive(opts: unknown): boolean {
  return typeof opts === 'object' && opts !== null && 'flag' in opts && opts.flag === 'wx';
}

/** The entry at `p` itself, a final link not followed; `null` when there is none. */
function entryAt(fs: FsSync, p: string): FsStat | null {
  try {
    return fs.lstatSync(p);
  } catch (error) {
    absentOnProbe(error);
    return null;
  }
}

/** `fs`: the namespace view (a link-resolving {@link FsSync}); links + modes carried. */
export function vfsToGitFs(fs: FsSync): GitFs {
  return {
    promises: {
      readFile: (p, opts) =>
        later(() => {
          const bytes = new Uint8Array(fs.readFileBytesSync(p));
          const encoding = typeof opts === 'string' ? opts : opts?.encoding;
          return encoding === 'utf8' ? new TextDecoder().decode(bytes) : bytes;
        }),
      // Node `writeFile` mode: create only, umask applied (isomorphic-git writes 100755 as 0o777).
      // `wx`: the probe and the write are one synchronous call, nothing of this realm between them.
      writeFile: (p, data, opts) =>
        later(() => {
          const mode = createMode(opts);
          if (exclusive(opts) && entryAt(fs, p))
            throw makeError(`EEXIST: file already exists, open '${p}'`, 'EEXIST');
          const bytes = typeof data === 'string' ? encoder.encode(data) : new Uint8Array(data);
          fs.writeFileSync(p, bytes, mode === undefined ? undefined : mode & ~UMASK);
        }),
      async sync(p) {
        // The store knows a failed save by its real path; a link itself is not gone through.
        const dir = dirname(p);
        const real = fs.statSyncOrNull(dir) ? joinPath(fs.realpathSync(dir), basename(p)) : p;
        await fs.syncFile(real);
      },
      unlink: (p) => later(() => fs.rmSync(p, {})),
      readdir: (p) => later(() => fs.readdirSync(p).map((d) => d.name)),
      mkdir: (p) => later(() => fs.mkdirSync(p, {})),
      rmdir: (p) => later(() => fs.rmSync(p, { recursive: false })),
      stat: (p) => later(() => syncGitStat(fs.statSync(p), p)),
      lstat: (p) => later(() => syncGitStat(fs.lstatSync(p), p)),
      realpath: (p) => later(() => fs.realpathSync(p)),
      readlink: (p) => later(() => fs.readlinkSync(p)),
      symlink: (target, p) => later(() => fs.symlinkSync(target, p)),
      chmod: (p, mode) => later(() => fs.chmodSync(p, mode)),
      rename: (from, to) => later(() => fs.renameSync(from, to)),
    },
  };
}

/**
 * isomorphic-git reads version 3 and says nothing of its flags: a file of `skip-worktree` would be
 * committed as deleted, one of `add -N` as empty. Refused here, whichever verb reads the index.
 */
function assertIndexVersion(index: Uint8Array | string): void {
  if (typeof index === 'string' || new TextDecoder().decode(index.subarray(0, 4)) !== 'DIRC')
    return;
  const version = new DataView(index.buffer, index.byteOffset, index.byteLength).getUint32(4);
  if (version !== 2) throw new NotImplementedError(`git.index.version-${version}`);
}

/**
 * git never descends a worktree link (probe, git 2.43: untracked `dlink -> d` → `?? dlink`, not
 * `dlink/f`); isomorphic-git's walker readdirs every entry, so a link inside `dir` answers
 * ENOTDIR (= leaf). `dir` itself and links above it are followed, as a process cwd is.
 */
export function worktreeLinksAsLeaves(fs: GitFs, dir: string): GitFs {
  const root = normalizePath(dir);
  const inside = root === '/' ? '/' : `${root}/`;
  const inner = fs.promises;
  const dotgit = joinPath(root, '.git');
  const rootIgnore = joinPath(root, '.gitignore');
  // Resolve before isomorphic-git joins relative targets lexically (link/.. is physical).
  const readGitdir = async (): Promise<string> => {
    const pointer = await inner.readFile(dotgit, 'utf8');
    const target =
      typeof pointer === 'string' && pointer.startsWith('gitdir: ')
        ? pointer.slice(8).replace(/[\r\n]+$/, '')
        : '';
    if (!target) throw makeError('Invalid gitdir file', 'EINVAL');
    const path = target.startsWith('/') ? target : `${dir}/${target}`;
    return inner.realpath ? inner.realpath(path) : path;
  };
  const localRules = async (path: string) => {
    if ((await inner.lstat(path)).isSymbolicLink()) return '';
    return inner.readFile(path, 'utf8');
  };
  // Read only by isomorphic-git's pop of its own older stash; everything else asks `IgnoreRules`.
  // GitIgnoreManager reapplies info/exclude in every subdirectory. Feed those rules
  // once at root scope, below the root .gitignore, even if that file is absent or a link.
  const rootRules = async () => {
    const gitdir = (await inner.stat(dotgit)).isFile() ? await readGitdir() : dotgit;
    const excludes = await inner.readFile(`${gitdir}/info/exclude`, 'utf8').catch(absentOnProbe);
    const local = await localRules(rootIgnore).catch(absentOnProbe);
    return excludes ? `${excludes}\n${local || ''}` : local || '';
  };
  // Verb-by-verb (never a spread): a prototype-carried GitFs stays valid.
  return {
    promises: {
      async readFile(p, opts) {
        // Only discovery and ignore-manager text reads. Blob reads keep the original bytes.
        if (opts === 'utf8') {
          if (p === dotgit) {
            const target = await readGitdir();
            // discoverGitdir trims trailing whitespace, including valid filename bytes.
            return `gitdir: ${target.trimEnd() !== target ? `${target}/` : target}`;
          }
          if (p === rootIgnore) return rootRules();
          if (p.endsWith('/.gitignore') && p.startsWith(inside)) return localRules(p);
          if (p.endsWith('/info/exclude')) throw makeError('Rules included at root', 'ENOENT');
        }
        const bytes = await inner.readFile(p, opts);
        if (p?.endsWith('/index') && (!p.startsWith(inside) || p.startsWith(`${dotgit}/`)))
          assertIndexVersion(bytes);
        return bytes;
      },
      writeFile: (p, data, opts) => inner.writeFile(p, data, opts),
      sync: (p) => inner.sync?.(p),
      unlink: (p) => inner.unlink(p),
      async readdir(p) {
        const at = normalizePath(p);
        if (at !== root && at.startsWith(inside) && (await inner.lstat(p)).isSymbolicLink()) {
          throw makeError(`ENOTDIR: not a directory, scandir '${p}'`, 'ENOTDIR');
        }
        return inner.readdir(p);
      },
      mkdir: (p) => inner.mkdir(p),
      rmdir: (p) => inner.rmdir(p),
      stat: (p) => inner.stat(p),
      lstat: (p) => (normalizePath(p) === root ? inner.stat(p) : inner.lstat(p)),
      readlink: (p) => inner.readlink(p),
      realpath: inner.realpath && ((p) => inner.realpath!(p)),
      symlink: (target, p) => inner.symlink(target, p),
      chmod: (p, mode) => inner.chmod(p, mode),
      rename: (from, to) => inner.rename(from, to),
    },
  };
}
