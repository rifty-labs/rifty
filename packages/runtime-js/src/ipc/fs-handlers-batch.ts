/**
 * Owner-side compound & batched fs.* sync-RPC executors (open, mkdirp, batch).
 */
import type { FsSync, VfsMutationGuard, VfsMutationIntent } from '@riftydev/vfs';
import { VfsError, guardVfsMutations } from '@riftydev/vfs/internal';
import type { FastSyncMirror } from '../builtins/fs-fast-mirror.ts';
import {
  type FsBatchItemReply,
  type FsBatchOp,
  type FsMkdirpBinaryRequest,
  type FsOpenBinaryRequest,
  OPEN_FLAG_CREATE,
  OPEN_FLAG_DIRECTORY,
  OPEN_FLAG_EXCL,
  OPEN_FLAG_NOFOLLOW,
  OPEN_FLAG_TRUNC,
  OPEN_FLAG_WRITABLE,
  batchOpIntent,
} from './fs-rpc-batch.ts';

function lstatDirect(vfs: FsSync, path: string): ReturnType<FsSync['lstatSync']> | null {
  try {
    return vfs.lstatSync(path);
  } catch (err) {
    if (err instanceof VfsError && err.code === 'ENOENT') return null;
    throw err;
  }
}

function asFastMirror(vfs: FsSync): FastSyncMirror | null {
  const candidate = vfs as Partial<FastSyncMirror>;
  return typeof candidate.openFastSync === 'function' &&
    typeof candidate.mkdirpFastSync === 'function' &&
    typeof candidate.execBatchSync === 'function'
    ? (candidate as FastSyncMirror)
    : null;
}

export function executeFastOpen(
  vfs: FsSync,
  req: FsOpenBinaryRequest,
): { readonly real: string; readonly existed: boolean } {
  const relay = asFastMirror(vfs);
  if (relay !== null) return relay.openFastSync(req.path, req.flags, req.mode);
  const { path, flags, mode } = req;
  const create = (flags & OPEN_FLAG_CREATE) !== 0;
  const exclusive = (flags & OPEN_FLAG_EXCL) !== 0;
  const truncate = (flags & OPEN_FLAG_TRUNC) !== 0;
  const directory = (flags & OPEN_FLAG_DIRECTORY) !== 0;
  const noFollow = (flags & OPEN_FLAG_NOFOLLOW) !== 0;
  const writable = (flags & OPEN_FLAG_WRITABLE) !== 0;

  // lstat throws ELINK if any ancestor is a symlink.
  const existing = lstatDirect(vfs, path);
  if (existing !== null) {
    if (create && exclusive) throw new VfsError('EEXIST', path);
    if (existing.isSymbolicLink === true) {
      if (noFollow) throw new VfsError(directory ? 'ENOTDIR' : 'ELOOP', path);
      throw new VfsError('ELINK', path);
    }
    if (directory && !existing.isDirectory) throw new VfsError('ENOTDIR', path);
    if (existing.isDirectory && (writable || truncate)) throw new VfsError('EISDIR', path);
    if (truncate && existing.isFile) vfs.writeFileSync(path, new Uint8Array());
    return { real: path, existed: true };
  }
  if (!create) throw new VfsError('ENOENT', path);
  vfs.writeFileSync(path, new Uint8Array(), mode);
  return { real: path, existed: false };
}

export function executeFastMkdirp(
  vfs: FsSync,
  req: FsMkdirpBinaryRequest,
): { readonly first: string | null; readonly alreadyExists: boolean } {
  const relay = asFastMirror(vfs);
  if (relay !== null) {
    const first = relay.mkdirpFastSync(req.path, req.mode);
    return { first, alreadyExists: first === null };
  }
  const { path, mode } = req;
  if (path === '/') return { first: null, alreadyExists: true };
  const existing = lstatDirect(vfs, path);
  if (existing !== null) {
    if (existing.isSymbolicLink === true) throw new VfsError('ELINK', path);
    if (!existing.isDirectory) throw new VfsError('EEXIST', path);
    return { first: null, alreadyExists: true };
  }
  // Find first missing prefix in memory (O(depth) Map lookups).
  let first: string | null = null;
  let pos = 1;
  while (pos <= path.length) {
    const next = path.indexOf('/', pos);
    const prefix = next === -1 ? path : path.slice(0, next);
    const st = lstatDirect(vfs, prefix);
    if (st === null) {
      first = prefix;
      break;
    }
    if (st.isSymbolicLink === true) throw new VfsError('ELINK', prefix);
    if (!st.isDirectory) {
      throw new VfsError(next === -1 ? 'EEXIST' : 'ENOTDIR', prefix);
    }
    if (next === -1) break;
    pos = next + 1;
  }
  if (first === null) return { first: null, alreadyExists: true };
  vfs.mkdirSync(path, { recursive: true, mode });
  return { first, alreadyExists: false };
}

function runOneBatchOp(vfs: FsSync, item: FsBatchOp): unknown {
  switch (item.op) {
    case 'mkdir':
      if (item.recursive) return executeFastMkdirp(vfs, { path: item.path, mode: item.mode }).first;
      vfs.mkdirSync(item.path, { recursive: false, mode: item.mode });
      return null;
    case 'writeFile':
      vfs.writeFileSync(item.path, item.data, item.mode);
      return null;
    case 'writeRange':
      return vfs.writeFileRangeSync(item.path, item.data, item.position);
    case 'copyFile': {
      if (item.excl) {
        // Source is checked before COPYFILE_EXCL checks destination (Node parity).
        const srcSt = vfs.statSync(item.src);
        if (srcSt.isDirectory) throw new VfsError('EISDIR', item.src);
        if (lstatDirect(vfs, item.dst) !== null) throw new VfsError('EEXIST', item.dst);
      }
      vfs.copyFileSync(item.src, item.dst);
      return null;
    }
    case 'symlink':
      vfs.symlinkSync(item.target, item.path);
      return null;
    case 'rename':
      vfs.renameSync(item.src, item.dst);
      return null;
    case 'chmod':
      vfs.chmodSync(item.path, item.mode);
      return null;
    case 'utimes':
      vfs.utimes(item.path, item.atimeMs, item.mtimeMs);
      return null;
    case 'unlink': {
      const st = vfs.lstatSync(item.path);
      if (st.isDirectory) throw new VfsError('EISDIR', item.path);
      vfs.rmSync(item.path, {});
      return null;
    }
    case 'open':
      return executeFastOpen(vfs, item);
  }
}

export function executeFsBatch(
  getVfs: () => FsSync,
  mutationGuard: VfsMutationGuard | undefined,
  ops: readonly FsBatchOp[],
  detached?: AbortSignal,
): readonly FsBatchItemReply[] | Promise<readonly FsBatchItemReply[]> {
  const intents: VfsMutationIntent[] = [];
  for (const item of ops) {
    const intent = batchOpIntent(item);
    if (intent !== null) intents.push(intent);
  }
  const runAll = (): readonly FsBatchItemReply[] => {
    detached?.throwIfAborted();
    const vfs = getVfs();
    const relay = asFastMirror(vfs);
    if (relay !== null) return relay.execBatchSync(ops);
    const replies: FsBatchItemReply[] = new Array(ops.length);
    for (let i = 0; i < ops.length; i++) {
      const item = ops[i] as FsBatchOp;
      try {
        replies[i] = { ok: true, value: runOneBatchOp(vfs, item) };
      } catch (error) {
        if (error instanceof VfsError) {
          replies[i] = { ok: false, code: error.code, path: error.path, message: error.message };
        } else {
          throw error;
        }
      }
    }
    return replies;
  };
  return intents.length > 0 ? guardVfsMutations(mutationGuard, intents, runAll) : runAll();
}
