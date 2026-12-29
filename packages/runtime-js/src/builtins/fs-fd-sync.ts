/**
 * The fd table's Sync core (Node v24.16.0, Linux): `open`/`close`/`read`/`write`/`fstat`/`ftruncate`/`futimes`
 * Sync, the open flags and their preflight, `constants`. Below `fs.ts` and the fd members built on it
 * (`fs-fd-io.ts`, `fs-filehandle.ts`), so neither imports `fs.ts`.
 */

import { NotImplementedError, unpooledFromString } from '@riftydev/io';
import { VfsError } from '@riftydev/vfs/internal';
import { outOfRange } from '../internal/node-received.ts';
import type { Encoding } from './buffer.ts';
import { validatedInteger } from './fs-arguments.ts';
import { fsError, withSyscall } from './fs-errors.ts';
import { type FdRecord, closeFd, fdTable, getFd, onFdFile, validatedFd } from './fs-fd.ts';
import { type PathLike, asked, linked, pathToString, resolvePath } from './fs-path.ts';
import {
  type FdReadOptions,
  type ReadPosition,
  assertNonNegativeInteger,
  checkedSliceBounds,
  readPositionOf,
  validatedReadBuffer,
  writePositionOf,
} from './fs-read-arguments.ts';
import { type BigIntStats, type StatOptions, type Stats, shapeStats, statsOf } from './fs-stats.ts';
import { closeStdin, readStdinSync, statOutput, statStdin, writeStdio } from './fs-stdio.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { setTimes, utimesArgs } from './fs-times.ts';
import { sameRealmCallbacks } from './process-bootstrap-identity.ts';
import { masked, parseFileMode } from './process-umask.ts';
import { bytesOf, isView, storeBytesSet } from './view-bytes.ts';
const { Uint8Array } = globalThis; // as at load: a program replacing the global changes no write

export type OpenFlags = string | number;

export interface ParsedOpenFlags {
  readable: boolean;
  writable: boolean;
  create: boolean;
  exclusive: boolean;
  truncate: boolean;
  append: boolean;
  directory: boolean;
  noFollow: boolean;
  /** `O_SYNC`/`O_DSYNC` of a file written to: each write answers as `fsync` after it would. */
  sync: boolean;
}

// ADR-0153: faithful Node Linux-ABI fs constants (real numeric values; gap lives at the
// syscall boundary in `parseOpenFlags`/`copyFileSync`, not on a constant read). Linux-ABI
// to match the Linux-pinned `os.constants` — excludes macOS-only `O_SYMLINK`. O_* values
// mirror asm-generic/fcntl.h; mode bits / UV_* are POSIX/libuv (cross-platform). Verified
// against the Node oracle by the constants parity case (CI-Linux for the divergent O_*).
export const constants = {
  F_OK: 0,
  R_OK: 4,
  W_OK: 2,
  X_OK: 1,
  O_RDONLY: 0,
  O_WRONLY: 1,
  O_RDWR: 2,
  O_CREAT: 64,
  O_EXCL: 128,
  O_NOCTTY: 256,
  O_TRUNC: 512,
  O_APPEND: 1024,
  O_NONBLOCK: 2048,
  O_DSYNC: 4096,
  O_DIRECT: 16384,
  O_DIRECTORY: 65536,
  O_NOFOLLOW: 131072,
  O_NOATIME: 262144,
  O_SYNC: 1052672,
  S_IFMT: 61440,
  S_IFREG: 32768,
  S_IFDIR: 16384,
  S_IFCHR: 8192,
  S_IFBLK: 24576,
  S_IFIFO: 4096,
  S_IFLNK: 40960,
  S_IFSOCK: 49152,
  S_IRWXU: 448,
  S_IRUSR: 256,
  S_IWUSR: 128,
  S_IXUSR: 64,
  S_IRWXG: 56,
  S_IRGRP: 32,
  S_IWGRP: 16,
  S_IXGRP: 8,
  S_IRWXO: 7,
  S_IROTH: 4,
  S_IWOTH: 2,
  S_IXOTH: 1,
  COPYFILE_EXCL: 1,
  COPYFILE_FICLONE: 2,
  COPYFILE_FICLONE_FORCE: 4,
  UV_FS_O_FILEMAP: 0,
  UV_FS_SYMLINK_DIR: 1,
  UV_FS_SYMLINK_JUNCTION: 2,
  UV_FS_COPYFILE_EXCL: 1,
  UV_FS_COPYFILE_FICLONE: 2,
  UV_FS_COPYFILE_FICLONE_FORCE: 4,
  UV_DIRENT_UNKNOWN: 0,
  UV_DIRENT_FILE: 1,
  UV_DIRENT_DIR: 2,
  UV_DIRENT_LINK: 3,
  UV_DIRENT_FIFO: 4,
  UV_DIRENT_SOCKET: 5,
  UV_DIRENT_CHAR: 6,
  UV_DIRENT_BLOCK: 7,
} as const;

let nextFd = 3;

/** Open files a program may hold past stdio: Node raises its soft limit to the hard one, 524288 under systemd. */
const FD_LIMIT = 524288 - 3;

/**
 * Strict preflight probe for open-semantics entry points (openSync + flagged
 * read/write + access): only a true miss is `null`; ENOTDIR through a file
 * propagates (Node: `open 'plain.txt/deep'` → ENOTDIR). The non-throwing
 * `statSyncOrNull`/`existsSync` probes collapse that case to "missing" —
 * correct for the module resolver's candidate walk (ADR-0083), wrong here.
 */
export function statStrictOrNull(
  np: string,
): { isFile: boolean; isDirectory: boolean; mode?: number; socket?: string } | null {
  try {
    return syncMirror().statSync(np);
  } catch (err) {
    if (err instanceof VfsError && err.code === 'ENOENT') return null;
    throw err;
  }
}

/** The entry itself (a link not followed), or `null` for a miss. */
export function lstatOrNull(np: string): { isDirectory: boolean; isSymbolicLink?: boolean } | null {
  try {
    return syncMirror().lstatSync(np);
  } catch (err) {
    if (err instanceof VfsError && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

export function parseOpenFlags(flags: OpenFlags): ParsedOpenFlags {
  const numeric = typeof flags === 'number' ? flags : openFlagsFromString(flags);
  // Node's `validateInt32`: a wider number's low bits are another flag.
  if (!Number.isInteger(numeric)) throw outOfRange('flags', 'an integer', numeric);
  if (numeric !== (numeric | 0))
    throw outOfRange('flags', '>= -2147483648 && <= 2147483647', numeric);
  if (numeric < 0) throw fsError('EINVAL', undefined, 'open');

  // ADR-0153: classify flag bits. Behavioral flags rifty implements; inert flags are no-ops
  // on a regular VFS file (accepted, like Node); anything else → EINVAL.
  const behavioral =
    constants.O_WRONLY |
    constants.O_RDWR |
    constants.O_CREAT |
    constants.O_EXCL |
    constants.O_TRUNC |
    constants.O_APPEND |
    constants.O_DIRECTORY |
    constants.O_NOFOLLOW;
  const inert =
    constants.O_NOCTTY | constants.O_NONBLOCK | constants.O_DIRECT | constants.O_NOATIME;
  const durability = constants.O_SYNC; // its bits include O_DSYNC's
  if ((numeric & ~(behavioral | inert | durability)) !== 0)
    throw fsError('EINVAL', undefined, 'open');

  const access = numeric & 3;
  if (access === 3) throw fsError('EINVAL', undefined, 'open');
  const writable = access === constants.O_WRONLY || access === constants.O_RDWR;
  const readable = access === constants.O_RDONLY || access === constants.O_RDWR;
  const truncate = (numeric & constants.O_TRUNC) !== 0;
  const append = (numeric & constants.O_APPEND) !== 0;
  if ((truncate || append) && !writable) throw fsError('EINVAL', undefined, 'open');

  return {
    readable,
    writable,
    create: (numeric & constants.O_CREAT) !== 0,
    exclusive: (numeric & constants.O_EXCL) !== 0,
    truncate,
    append,
    directory: (numeric & constants.O_DIRECTORY) !== 0,
    noFollow: (numeric & constants.O_NOFOLLOW) !== 0,
    // Reading alone has nothing to make durable.
    sync: writable && (numeric & durability) !== 0,
  };
}

function openFlagsFromString(flags: string): number {
  switch (flags) {
    case 'r':
      return constants.O_RDONLY;
    case 'r+':
      return constants.O_RDWR;
    case 'w':
      return constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC;
    case 'wx':
    case 'xw':
      return constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_EXCL;
    case 'w+':
      return constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC;
    case 'wx+':
    case 'xw+':
      return constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_EXCL;
    case 'a':
      return constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND;
    case 'ax':
    case 'xa':
      return constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_EXCL;
    case 'a+':
      return constants.O_RDWR | constants.O_CREAT | constants.O_APPEND;
    case 'ax+':
    case 'xa+':
      return constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | constants.O_EXCL;
    case 'rs':
    case 'sr':
      return constants.O_RDONLY | constants.O_SYNC;
    case 'rs+':
    case 'sr+':
      return constants.O_RDWR | constants.O_SYNC;
    case 'as':
    case 'sa':
      return constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_SYNC;
    case 'as+':
    case 'sa+':
      return constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | constants.O_SYNC;
    default:
      throw fsError('EINVAL', undefined, 'open');
  }
}

/**
 * Node open(2) preflight shared by `openSync` and the flagged
 * `readFileSync`/`writeFileSync`/`appendFileSync` branches (review 2026-07-05
 * handoff #2: four hand-rolled copies drifted — flagged directory reads fell
 * through to a read-shaped EISDIR, appendFile raised EISDIR where Node's
 * O_EXCL existence check wins with EEXIST). Check order matches Node:
 * EINVAL (O_CREAT|O_DIRECTORY, before any target inspection) →
 * EEXIST (O_CREAT|O_EXCL) → ENOTDIR (O_DIRECTORY on non-dir) → EISDIR
 * (writable/truncating a directory) → ENOENT (miss without O_CREAT); applies
 * the create/truncate open side effects. All failures are open-shaped.
 */
export function openPreflight(
  p: PathLike,
  parsed: ParsedOpenFlags,
  mode = masked(0o666),
): { existed: boolean } {
  const ps = pathToString(p);
  // O_CREAT|O_DIRECTORY is an invalid COMBINATION: EINVAL before any target
  // inspection — existing file, existing dir and missing target all EINVAL
  // (node v24, linux AND darwin; parity: fs/open-flag-target-matrix).
  if (parsed.create && parsed.directory) throw fsError('EINVAL', ps, 'open');
  const a = withSyscall('open', p, () => asked(p));
  const np = a.entry;
  const dirNamed = a.slashed;
  const exclusive = parsed.create && parsed.exclusive;
  // O_NOFOLLOW: a link as the final name, dangling too (ADR-0596); a slashed name is followed.
  // With O_DIRECTORY the lookup's own demand for a directory refuses the link first; O_EXCL's
  // `EEXIST` comes first.
  if (
    parsed.noFollow &&
    !dirNamed &&
    !exclusive &&
    withSyscall('open', p, () => lstatOrNull(np))?.isSymbolicLink
  )
    throw fsError(parsed.directory ? 'ENOTDIR' : 'ELOOP', ps, 'open');
  // What is there; with O_CREAT the open is vfs `create`'s (a missing name made there).
  const stat = withSyscall('open', p, () =>
    parsed.create
      ? linked().create(
          a,
          (path) => {
            const there = statStrictOrNull(path);
            if (there === null) syncMirror().writeFileSync(path, new Uint8Array(), mode);
            else if (there.isDirectory) throw new VfsError('EISDIR', path);
            return there;
          },
          parsed.exclusive,
        )
      : statStrictOrNull(np),
  );
  if (stat) {
    if ((parsed.directory || dirNamed) && !stat.isDirectory) throw fsError('ENOTDIR', ps, 'open');
    if (stat.socket !== undefined) throw fsError('ENXIO', ps, 'open');
    if (stat.isDirectory && (parsed.writable || parsed.truncate)) {
      throw fsError('EISDIR', ps, 'open');
    }
    if (parsed.truncate && stat.isFile) {
      withSyscall('open', p, () => syncMirror().writeFileSync(np, new Uint8Array()));
    }
  } else if (!parsed.create) throw fsError('ENOENT', ps, 'open');
  return { existed: stat !== null };
}

export function resizeFile(path: string, len: number): void {
  assertNonNegativeInteger(len, 'len');
  const mirror = syncMirror();
  const stat = mirror.statSync(path);
  if (stat.isDirectory) throw new VfsError('EISDIR', path);
  const copyLen = Math.min(stat.size ?? 0, len);
  let next: Uint8Array;
  if (copyLen === len) {
    // Shrinking or same size: one isolated range copy straight into the new FileNode.
    next = mirror.readFileRangeSync(path, 0, len);
  } else {
    // Extending: allocate target once and stream existing bytes in 1 MiB isolated chunks.
    next = new Uint8Array(len);
    const CHUNK = 1 << 20;
    for (let off = 0; off < copyLen; off += CHUNK) {
      storeBytesSet(next, mirror.readFileRangeSync(path, off, Math.min(CHUNK, copyLen - off)), off);
    }
  }
  mirror.writeFileSync(path, next);
}

/** `O_SYNC` over a store durable only later is refused before anything is created, emptied or written. */
function assertSyncedInCall(): void {
  let later: Promise<void> | undefined;
  try {
    const root = syncMirror().openFileSync('/');
    try {
      later = root.syncFile(true);
    } finally {
      root.closeSync();
    }
  } catch {
    return; // of an earlier save: the writes' to tell
  }
  if (later !== undefined) throw notInCall(later, 'fs.openSync.O_SYNC');
}

const notInCall = (later: Promise<void>, surface: string): NotImplementedError => {
  later.catch(() => {}); // its outcome is the async forms' to report
  return new NotImplementedError(
    surface,
    "this realm's store becomes durable after an asynchronous drain (OPFS in its own realm); fs.fsync waits for it",
  );
};

/** The store's durability for the file in this call, as `fsyncSync` answers it; `surface` names a store that has none. */
export function syncedNow(record: FdRecord, syscall: string, surface: string): void {
  // Not `onFdFile`: a file a `cp` replaced has nothing left to refuse.
  const later = withSyscall(syscall, undefined, () => record.file.syncFile(true));
  if (later !== undefined) throw notInCall(later, surface);
}

export function writeBytesAt(
  record: FdRecord,
  bytes: Uint8Array,
  position: number | null,
  on = onFdFile,
): number {
  if (!record.writable) throw fsError('EBADF', undefined, 'write');
  if (bytes.byteLength === 0) return 0; // write(2): neither the file nor the offset changes
  // One positional store call (ADR-0576 §2); O_APPEND: at the end, whatever the position (Linux pwrite).
  const at = record.append ? null : (position ?? record.position);
  const end = on(record, 'write', (file) => file.writeRangeSync(bytes, at));
  if (record.sync) syncedNow(record, 'write', 'fs.openSync.O_SYNC');
  if (position === null) record.position = end;
  return bytes.byteLength;
}

export function openSync(p: PathLike, flags: OpenFlags = 'r', mode?: number | string): number {
  const parsed = parseOpenFlags(flags);
  if (parsed.sync) assertSyncedInCall();
  const created = masked(parseFileMode(mode, 'mode', 0o666));
  // Linux takes the descriptor before it looks at the path: nothing is created.
  if (fdTable.size >= FD_LIMIT) throw fsError('EMFILE', pathToString(p), 'open');
  const { existed } = openPreflight(p, { ...parsed, truncate: false }, created);
  // Taken first, then emptied: a file another process puts at the path meanwhile is the one opened.
  const file = withSyscall('open', p, () => {
    const taken = syncMirror().openFileSync(resolvePath(p));
    try {
      if (parsed.truncate && existed) taken.truncateSync(0);
      return taken;
    } catch (error) {
      taken.closeSync();
      throw error;
    }
  });
  const fd = nextFd++;
  fdTable.set(fd, {
    file,
    owner: sameRealmCallbacks(),
    readable: parsed.readable,
    writable: parsed.writable,
    append: parsed.append,
    sync: parsed.sync,
    position: 0,
    replaced: false,
    closed: false,
    holders: 1,
  });
  return fd;
}

export function closeSync(fd: number): void {
  validatedFd(fd);
  if (fd === 0) {
    closeStdin();
    return;
  }
  const record = fdTable.get(fd);
  if (!record) throw fsError('EBADF', undefined, 'close');
  closeFd(fd, record);
}

export function readSync(
  fd: number,
  buffer: ArrayBufferView,
  offset: number,
  length: number,
  position: ReadPosition,
): number;
export function readSync(fd: number, buffer: ArrayBufferView, options?: FdReadOptions): number;
export function readSync(
  fd: number,
  buffer: ArrayBufferView,
  offsetOrOptions: number | FdReadOptions = 0,
  length?: number,
  position?: ReadPosition,
): number {
  validatedReadBuffer(buffer);
  const offset =
    typeof offsetOrOptions === 'number' ? offsetOrOptions : (offsetOrOptions.offset ?? 0);
  const count =
    typeof offsetOrOptions === 'number'
      ? (length ?? buffer.byteLength - offset)
      : (offsetOrOptions.length ?? buffer.byteLength - offset);
  const rawPos =
    typeof offsetOrOptions === 'number' ? (position ?? null) : (offsetOrOptions.position ?? null);
  // Node's order: offset, position, then a zero length returns 0 before the fd
  // is touched (a write-only, closed or directory fd included), then bounds.
  assertNonNegativeInteger(offset, 'offset');
  assertNonNegativeInteger(count, 'length');
  const pos = readPositionOf(rawPos, count);
  if (count === 0) return 0;
  const record = fd === 0 ? null : getFd(fd, 'read');
  if (record && !record.readable) throw fsError('EBADF', undefined, 'read');
  checkedSliceBounds(buffer, offset, count);

  if (record === null) return readStdinSync(buffer, offset, count, pos);
  const start = pos ?? record.position;
  // One positional store call (ADR-0576); EISDIR comes from the store.
  const bytes = onFdFile(record, 'read', (file) => file.readRangeSync(start, count));
  bytesOf(buffer, offset, bytes.byteLength).set(bytes);
  if (pos === null) record.position += bytes.byteLength;
  return bytes.byteLength;
}

export function writeSync(
  fd: number,
  buffer: Uint8Array,
  offset?: number,
  length?: number,
  position?: number | null,
): number;
export function writeSync(
  fd: number,
  str: string,
  position?: number | null,
  encoding?: Encoding,
): number;
export function writeSync(
  fd: number,
  data: Uint8Array | string,
  offsetOrPosition?: number | null | FdReadOptions,
  lengthOrEncoding?: number | Encoding,
  position?: number | null,
): number {
  const record = fd === 0 || fd === 1 || fd === 2 ? null : getFd(fd, 'write');
  if (typeof data === 'string') {
    const pos = writePositionOf(offsetOrPosition);
    const enc = typeof lengthOrEncoding === 'string' ? lengthOrEncoding : 'utf8';
    // Node writes a string natively (`binding.writeString`): no pool.
    const bytes = unpooledFromString(data, enc);
    return record === null ? writeStdio(fd, bytes, pos) : writeBytesAt(record, bytes, pos);
  }
  if (!isView(data)) throw new TypeError('data must be a string or Uint8Array');
  let [offset, length, at] = [offsetOrPosition, lengthOrEncoding as unknown, position as unknown];
  // Node: an object — `null` too — is the options form; what follows it is not read.
  if (typeof offset === 'object')
    ({
      offset = 0,
      length = data.byteLength - (offset as number),
      position: at = null,
    } = offset ?? {});
  const from = (offset ?? 0) as number;
  const count = typeof length === 'number' ? length : data.byteLength - from;
  const pos = writePositionOf(at);
  checkedSliceBounds(data, from, count);
  const bytes = bytesOf(data, from, count);
  return record === null ? writeStdio(fd, bytes, pos) : writeBytesAt(record, bytes, pos);
}

export function fstatSync(fd: number, options?: StatOptions): Stats | BigIntStats {
  if (fd === 0) return shapeStats(statStdin(), options);
  if (fd === 1 || fd === 2) return shapeStats(statOutput(fd), options);
  const record = getFd(fd, 'fstat');
  const vs = onFdFile(record, 'fstat', (file) => file.statSync());
  return shapeStats(statsOf(vs), options);
}

/** Node's: `len` an integer, below 0 is 0. */
export function ftruncateSync(fd: number, len: unknown = 0): void {
  const size = Math.max(0, validatedInteger(len, 'len'));
  const record = getFd(fd, 'ftruncate');
  // Node: ftruncate on a non-writable fd (read-only file OR directory) is
  // EINVAL, not EBADF (probed v24, review 2026-07-05 handoff #3).
  if (!record.writable) throw fsError('EINVAL', undefined, 'ftruncate');
  onFdFile(record, 'ftruncate', (file) => file.truncateSync(size));
}

// `fs.futimesSync`. `EBADF` (syscall `futime`, matching Node) on an unknown fd.
export function futimesSync(fd: number, atime: number | Date, mtime: number | Date): void {
  validatedFd(fd);
  futimesAt(fd, utimesArgs(atime, mtime));
}

/** The async forms' I/O: times converted at their call (Node's `toUnixTimestamp`). */
export function futimesAt(fd: number, times: [number, number]): void {
  onFdFile(getFd(fd, 'futime'), 'futime', (file) => setTimes(file, times));
}
