/** The realm's fd table. An fd is the file it opened (ADR-0645), an offset and its open mode. */
import { assertGuestAlive } from '@riftydev/kernel/internal';
import type { OpenFile } from '@riftydev/vfs';
import { VfsError } from '@riftydev/vfs/internal';
import { invalidArgType, outOfRange } from '../internal/node-received.ts';
import { fsError, withSyscall } from './fs-errors.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { publicNodeProcess } from './process-public.ts';
import { type Outputs, nameOutputs, outputsOf } from './stdio-fd-source.ts';

export interface FdRecord {
  readonly file: OpenFile;
  /** The same-realm child that opened it; absent: the realm's own program. */
  readonly owner?: object;
  readable: boolean;
  writable: boolean;
  append: boolean;
  /** `O_SYNC` (`as`, `rs+`). */
  sync: boolean;
  position: number;
  /** A `cp` that unlinks in Node overwrote its file: rifty's store has no copy of the old one. */
  replaced: boolean;
  /** Closed by the program's own code (a getter) while a call that found it reads its arguments. */
  closed: boolean;
  /** The fd and each running child whose output it is (Node: a dup): the file closes with the last. */
  holders: number;
}

export const fdTable = new Map<number, FdRecord>();

export function closeFd(fd: number, record: FdRecord): void {
  fdTable.delete(fd);
  record.closed = true;
  letGo(record);
}

export function letGo(record: FdRecord): void {
  if (--record.holders === 0) record.file.closeSync();
}

/** A same-realm child ended: what it left open closes, as a kernel does. */
export function closeFdsOf(owner: object): void {
  for (const [fd, record] of fdTable) if (record.owner === owner) closeFd(fd, record);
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

/** The program's fd: a dead program has none (ADR-0651), what it gave a child is the child's. */
export function getFd(fd: number, syscall: string): FdRecord {
  assertGuestAlive();
  validatedFd(fd);
  const record = fdTable.get(fd);
  if (!record) throw fsError('EBADF', undefined, syscall);
  return record;
}

/** `op` on the program's fd: `EBADF` once it is closed. */
export function onFdFile<T>(record: FdRecord, syscall: string, op: (file: OpenFile) => T): T {
  if (record.closed) throw fsError('EBADF', undefined, syscall);
  return onHeldFile(record, syscall, op);
}

/** `op` on the file any holder has, `ENOENT` once a `cp` replaced it. */
export function onHeldFile<T>(record: FdRecord, syscall: string, op: (file: OpenFile) => T): T {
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
  const process = publicNodeProcess();
  const outputs = outputsOf(process);
  if (fdTable.size === 0 && !outputs.some(Array.isArray)) {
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
    if (held !== undefined) {
      for (const record of fdTable.values()) if (record.file.ino === held) record.replaced = true;
      const lost = (to: unknown) => (to as readonly unknown[])[1] === held;
      nameOutputs(process, outputs.map((to) => (lost(to) ? 0 : to)) as unknown as Outputs);
    }
  }
}
