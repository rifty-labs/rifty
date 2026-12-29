/**
 * Owner side of a remote realm's open files (ADR-0645): `fs.open` puts the store's {@link OpenFile} in
 * the caller's table, the `fs.fd*` calls use it by id. The table is the caller's attachment: an exit, a
 * kill or a terminate closes what it left open, as a kernel does.
 */
import type { SyncRpcCallerContext, SyncRpcDispatcher } from '@riftydev/kernel';
import type { FsStat, FsSync, OpenFile, VfsMutationGuard } from '@riftydev/vfs';
import { VfsError, dirname, guardVfsMutations } from '@riftydev/vfs/internal';
import {
  FS_METHODS,
  type FsFdRequest,
  type FsOpenForWrite,
  type FsOpenForWriteRequest,
  type FsOpenReply,
  type FsOpenRequest,
  decodeFsReadRangeRequest,
  decodeFsWriteRangeRequest,
  isWriteOpener,
} from './fs-rpc-protocol.ts';

type Table = Map<number, OpenFile>;
// Per attachment, not per registration: a realm may register its handlers again while callers live.
const tables = new WeakMap<object, Table>();
/** A caller with no lifetime of its own lives as long as this realm. */
const REALM = {};
let nextId = 1;

function tableOf(caller: SyncRpcCallerContext | undefined): Table {
  caller?.detached?.throwIfAborted();
  const key = caller?.detached ?? REALM;
  const known = tables.get(key);
  if (known) return known;
  const table: Table = new Map();
  tables.set(key, table);
  caller?.detached?.addEventListener('abort', () => close(table, [...table.keys()]), {
    once: true,
  });
  return table;
}

function close(table: Table, ids: readonly number[]): void {
  for (const id of ids) {
    table.get(id)?.closeSync();
    table.delete(id);
  }
}

function fileOf(caller: SyncRpcCallerContext | undefined, id: number): OpenFile {
  const file = tableOf(caller).get(id);
  if (!file) throw new TypeError(`fs handler: no open file ${id} of this caller`);
  return file;
}

/**
 * What an open for writing meets: a plain file it may take, a free name it may make, or anything else
 * (a link, a socket's too; a directory; a refusal). `O_EXCL`'s `EEXIST` and `ENOENT` are thrown: were they the
 * caller's to find, a name let go meanwhile would be made by it over another program's new file.
 */
function writeTarget(
  vfs: FsSync,
  path: string,
  { create, exclusive }: FsOpenForWrite,
): 'file' | 'free' | 'other' {
  const missing = (error: unknown) => error instanceof VfsError && error.code === 'ENOENT';
  let there: FsStat;
  try {
    there = vfs.statSync(path);
  } catch (error) {
    if (!create || !missing(error)) return 'other';
    if (!exclusive) return 'free';
    // `O_EXCL` walks to its directory before the guard is asked.
    try {
      return vfs.lstatSync(dirname(path)).isDirectory ? 'free' : 'other';
    } catch (refusal) {
      if (missing(refusal)) throw new VfsError('ENOENT', path);
      return 'other';
    }
  }
  if (exclusive) throw new VfsError('EEXIST', path);
  return there.isFile ? 'file' : 'other';
}

export function installFsFdHandlers(
  dispatcher: Pick<SyncRpcDispatcher, 'register'>,
  getVfs: () => FsSync,
  guard?: VfsMutationGuard,
): void {
  /** A change of a file with no name left is no mutation of the tree the guard admits. */
  const change = <T>(
    caller: SyncRpcCallerContext | undefined,
    file: OpenFile,
    kind: 'write' | 'utimes' | 'chmod',
    apply: () => T,
  ): T | Promise<T> => {
    const path = guard && file.pathSync();
    if (typeof path !== 'string') return apply();
    return guardVfsMutations(guard, [{ kind, path }], () => {
      // The caller may have ended while the guard held the change.
      caller?.detached?.throwIfAborted();
      return apply();
    });
  };

  /** What both opens begin with: the caller's closed handles go; `put` keeps the file opened, `refused` closes it. */
  const opening = (payload: unknown, caller: SyncRpcCallerContext | undefined) => {
    const { path, closed } = payload as FsOpenRequest;
    if (typeof path !== 'string' || !Array.isArray(closed))
      throw new TypeError('fs.open: a path and the closed handles');
    const table = tableOf(caller);
    close(table, closed);
    const id = nextId++;
    return {
      path,
      put: (file: OpenFile): FsOpenReply => {
        table.set(id, file);
        return { id, ino: file.ino };
      },
      refused: (error: unknown): never => {
        close(table, [id]);
        throw error;
      },
    };
  };

  dispatcher.register(FS_METHODS.open, (payload, caller): FsOpenReply => {
    const { path, put } = opening(payload, caller);
    return put(getVfs().openFileSync(path));
  });

  dispatcher.register(
    FS_METHODS.openForWrite,
    (payload, caller): FsOpenReply | null | Promise<FsOpenReply | null> => {
      const { path, put, refused } = opening(payload, caller);
      const { write } = payload as FsOpenForWriteRequest;
      const vfs = getVfs();
      // A relay's store is another realm's: one exchange there too.
      if (isWriteOpener(vfs)) {
        const file = vfs.openForWriteSync(path, write);
        return file && put(file);
      }
      const target = writeTarget(vfs, path, write);
      if (target === 'other') return null;
      try {
        let done: FsOpenReply | null | Promise<FsOpenReply | null>;
        if (target === 'file') {
          const file = vfs.openFileSync(path);
          const reply = put(file);
          if (!write.truncate) return reply;
          done = change(caller, file, 'write', () => {
            file.truncateSync(0);
            return reply;
          });
        } else {
          done = guardVfsMutations(guard, [{ kind: 'write', path }], () => {
            caller?.detached?.throwIfAborted();
            // Another program may have made the file while the guard held this open: that one is taken.
            const now = writeTarget(vfs, path, write);
            if (now === 'other') return null;
            if (now === 'free') vfs.writeFileSync(path, new Uint8Array(), write.mode);
            const file = vfs.openFileSync(path);
            const reply = put(file);
            if (now === 'file' && write.truncate) file.truncateSync(0);
            return reply;
          });
        }
        return done instanceof Promise ? done.catch(refused) : done;
      } catch (error) {
        return refused(error);
      }
    },
  );

  dispatcher.register(
    FS_METHODS.fdRead,
    (payload, caller): Uint8Array => {
      const { path: id, offset, length } = payload as ReturnType<typeof decodeFsReadRangeRequest>;
      return fileOf(caller, Number(id)).readRangeSync(offset, length);
    },
    { decodeBinaryRequest: decodeFsReadRangeRequest },
  );

  dispatcher.register(
    FS_METHODS.fdWrite,
    (payload, caller): number | Promise<number> => {
      const { path: id, position, data } = payload as ReturnType<typeof decodeFsWriteRangeRequest>;
      const file = fileOf(caller, Number(id));
      return change(caller, file, 'write', () => file.writeRangeSync(data, position));
    },
    { decodeBinaryRequest: decodeFsWriteRangeRequest },
  );

  dispatcher.register(FS_METHODS.fd, (payload, caller): unknown => {
    const r = payload as FsFdRequest;
    const file = fileOf(caller, r.id);
    switch (r.op) {
      case 'path':
        return file.pathSync();
      case 'stat':
        return file.statSync();
      case 'sync':
        return file.syncFile()?.then(() => null) ?? null;
      case 'truncate':
        return change(caller, file, 'write', () => file.truncateSync(r.size));
      case 'utimes':
        return change(caller, file, 'utimes', () => file.utimes(r.atimeMs, r.mtimeMs));
      case 'chmod':
        return change(caller, file, 'chmod', () => file.chmodSync(r.mode));
      default:
        throw new TypeError(`fs.fd: unknown op ${(r as { op: unknown }).op}`);
    }
  });
}
