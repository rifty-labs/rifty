/** The realm's fd table. An fd is the file it opened (ADR-0645), an offset and its open mode. */
import type { OpenFile } from '@riftydev/vfs';
import { VfsError } from '@riftydev/vfs/internal';
import { invalidArgType, outOfRange } from '../internal/node-received.ts';
import { fsError, withSyscall } from './fs-errors.ts';
import { syncMirror } from './fs-sync-mirror.ts';

export interface FdRecord {
  readonly file: OpenFile;
  /** The same-realm child that opened it; absent: the realm's own program. */
  readonly owner?: object;
  readable: boolean;
  writable: boolean;
  append: boolean;
  position: number;
  /** A `cp` that unlinks in Node overwrote its file: rifty's store has no copy of the old one. */
  replaced?: boolean;
}

export const fdTable = new Map<number, FdRecord>();

function closeFds(which: (record: FdRecord) => boolean): void {
  for (const [fd, record] of fdTable)
    if (which(record)) {
      fdTable.delete(fd);
      record.file.closeSync();
    }
}

/** A same-realm child ended: what it left open closes, as a kernel does. */
export function closeFdsOf(owner: object): void {
  closeFds((record) => record.owner === owner);
}

/** Before a process run in this realm; the result, at its end, closes what was opened since. */
export function captureOpenFds(): () => void {
  const prior = new Set(fdTable.values());
  return () => closeFds((record) => !prior.has(record));
}

// Node attributes a bad-fd EBADF to the FAILING op's syscall ('read'/'write'/
// 'ftruncate'/'fstat'…), never a synthetic 'fd' (review 2026-07-05 handoff #3).
/** Node's JS `getValidatedFd`, thrown at the call (a closed `FileHandle`'s -1 included); its binding's texts for -1.5 or a bigint differ. */
export function validatedFd(fd: unknown): number {
  if (Object.is(fd, -0)) return 0;
  if (typeof fd !== 'number') throw invalidArgType('"fd" argument', 'of type number', fd);
  if (!Number.isInteger(fd)) throw outOfRange('fd', 'an integer', fd);
  if (fd < 0 || fd > 2147483647) throw outOfRange('fd', '>= 0 && <= 2147483647', fd);
  return fd;
}

export function getFd(fd: number, syscall: string): FdRecord {
  validatedFd(fd);
  const record = fdTable.get(fd);
  if (!record) throw fsError('EBADF', undefined, syscall);
  return record;
}

/** `op` on the fd's file; `ENOENT` once a `cp` replaced it. */
export function onFdFile<T>(record: FdRecord, syscall: string, op: (file: OpenFile) => T): T {
  return withSyscall(syscall, undefined, () => {
    if (record.replaced) throw new VfsError('ENOENT', '');
    return op(record.file);
  });
}

/**
 * `copy`, a file over `dst`, where Node's `cp` unlinks `dst` first and an fd on it keeps the old file.
 * rifty's store writes in place, so once it is called those fds have lost theirs, whatever it answers:
 * no host can say what it applied.
 */
// TODO(backlog: runtime-js/fs-cp-replaced-file-identity)
export function replacingFile(src: string, dst: string, copy: () => void): void {
  if (fdTable.size === 0) {
    copy();
    return;
  }
  const store = syncMirror();
  // A file onto itself: Node refuses it (`ERR_FS_CP_EINVAL`), rifty's store rewrites the same bytes.
  const at = src === dst ? null : store.statSyncOrNull(dst);
  const held = at?.isFile && store.statSyncOrNull(src)?.isFile ? at.metadata?.ino : undefined;
  try {
    copy();
  } finally {
    if (held !== undefined)
      for (const record of fdTable.values()) if (record.file.ino === held) record.replaced = true;
  }
}
