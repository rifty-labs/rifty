/**
 * Capability interface for worker sync-RPC mirrors exposing compound/batched fast paths.
 */
import type { FsSync } from '@riftydev/vfs';
import { linkStore } from '@riftydev/vfs/internal';
import {
  type FsBatchItemReply,
  type FsBatchOp,
  OPEN_FLAG_APPEND,
  OPEN_FLAG_CREATE,
  OPEN_FLAG_DIRECTORY,
  OPEN_FLAG_EXCL,
  OPEN_FLAG_NOFOLLOW,
  OPEN_FLAG_TRUNC,
  OPEN_FLAG_WRITABLE,
} from '../ipc/fs-rpc-batch.ts';

export interface FastSyncMirror extends FsSync {
  readonly hasFastMirror?: () => boolean;
  openFastSync(
    path: string,
    flags: number,
    mode: number,
  ): { readonly real: string; readonly existed: boolean };
  mkdirpFastSync(path: string, mode: number): string | null;
  execBatchSync(ops: readonly FsBatchOp[]): readonly FsBatchItemReply[];
}

export function fastMirrorOf(mirror: FsSync): FastSyncMirror | null {
  const raw = linkStore(mirror);
  const candidate = raw as Partial<FastSyncMirror>;
  if (typeof candidate.hasFastMirror === 'function' && !candidate.hasFastMirror()) return null;
  return typeof candidate.openFastSync === 'function' &&
    typeof candidate.mkdirpFastSync === 'function' &&
    typeof candidate.execBatchSync === 'function'
    ? (candidate as FastSyncMirror)
    : null;
}

export function isPlainPath(raw: string): boolean {
  return (
    raw.length > 0 &&
    !raw.endsWith('/') &&
    !raw.endsWith('/.') &&
    !raw.endsWith('/..') &&
    raw !== '.' &&
    raw !== '..' &&
    !raw.includes('/./') &&
    !raw.includes('/../')
  );
}

export function packOpenFlags(parsed: {
  readonly create: boolean;
  readonly exclusive: boolean;
  readonly truncate: boolean;
  readonly append: boolean;
  readonly directory: boolean;
  readonly noFollow: boolean;
  readonly writable: boolean;
}): number {
  return (
    (parsed.create ? OPEN_FLAG_CREATE : 0) |
    (parsed.exclusive ? OPEN_FLAG_EXCL : 0) |
    (parsed.truncate ? OPEN_FLAG_TRUNC : 0) |
    (parsed.append ? OPEN_FLAG_APPEND : 0) |
    (parsed.directory ? OPEN_FLAG_DIRECTORY : 0) |
    (parsed.noFollow ? OPEN_FLAG_NOFOLLOW : 0) |
    (parsed.writable ? OPEN_FLAG_WRITABLE : 0)
  );
}
