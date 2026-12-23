/**
 * Owner side of a remote realm's open files (ADR-0645): `fs.open` puts the store's {@link OpenFile} in
 * the caller's table, the `fs.fd*` calls use it by id. The table is the caller's attachment: an exit, a
 * kill or a terminate closes what it left open, as a kernel does.
 */
import type { SyncRpcCallerContext, SyncRpcDispatcher } from '@riftydev/kernel';
import type { FsSync, OpenFile, VfsMutationGuard } from '@riftydev/vfs';
import { guardVfsMutations } from '@riftydev/vfs/internal';
import {
  FS_METHODS,
  type FsFdRequest,
  type FsOpenReply,
  type FsOpenRequest,
  decodeFsReadRangeRequest,
  decodeFsWriteRangeRequest,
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

  dispatcher.register(FS_METHODS.open, (payload, caller): FsOpenReply => {
    const { path, closed } = payload as FsOpenRequest;
    if (typeof path !== 'string' || !Array.isArray(closed))
      throw new TypeError('fs.open: a path and the closed handles');
    const table = tableOf(caller);
    close(table, closed);
    const file = getVfs().openFileSync(path);
    const id = nextId++;
    table.set(id, file);
    return { id, ino: file.ino };
  });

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
