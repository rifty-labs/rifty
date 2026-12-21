import type { KernelSyncApi, SyncRpcCallerContext, SyncRpcDispatcher } from '@riftydev/kernel';
import type { SqliteFileRequest as Request, SqliteReply } from '@riftydev/net/sqlite/engine';
import {
  decodeFsWriteRangeRequest,
  encodeFsWriteRangeRequest,
} from '@riftydev/runtime-js/internal';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { guardVfsMutations, normalizePath } from '@riftydev/vfs/internal';

import { type GuestLayout, resolveGuestPath } from '../workers/guest-layout.ts';

const METHOD = 'sqlite.file';
// Reuse the range frame. Its UTF-8 key carries the owner handle and path.
// Read replies already travel as binary on the ordinary sync call.
export function sqliteCall(api: KernelSyncApi): KernelSyncApi['call'] {
  return (method, raw) => {
    const r = raw as Request;
    if (r.op !== 'write') return api.call(method, r);
    return api.callBinary(
      method,
      encodeFsWriteRangeRequest(JSON.stringify([r.path, r.id]), r.data, r.offset),
    );
  };
}
function decodeBinaryRequest(bytes: Uint8Array): Request {
  const { path: key, position, data } = decodeFsWriteRangeRequest(bytes);
  if (position === null) throw Error('Missing SQLite page offset');
  const [path, id] = JSON.parse(key) as [string, number];
  return { op: 'write', id, path, offset: position, data };
}

// Per physical caller, remember only which upstream handles to close on exit.
// A parent's own connection and its children share one upstream ring.
export function sqliteControl(
  call: KernelSyncApi['call'],
  lifetime?: AbortSignal,
  layout?: GuestLayout,
) {
  const open = new Map<number, string>();
  lifetime?.addEventListener(
    'abort',
    () => {
      for (const [id, path] of open) {
        call(METHOD, { op: 'close', path, id });
      }
      open.clear();
    },
    { once: true },
  );
  return <R extends Request>(request: R): SqliteReply<R> => {
    let req = request;
    if (layout) {
      const resolved = resolveGuestPath(layout, req.path);
      if (resolved.kind !== 'mount') throw Error('Unmapped SQLite path');
      req = { ...req, path: resolved.owner };
    }
    if (req.op !== 'open' && req.op !== 'delete' && open.get(req.id) !== req.path)
      throw Error('Unknown SQLite file');
    const result = call(METHOD, req);
    if (req.op === 'open') open.set(result as number, req.path);
    if (req.op === 'close') open.delete(req.id);
    return result as SqliteReply<R>;
  };
}

function requestOf(raw: unknown, caller?: SyncRpcCallerContext) {
  const req = raw as Request;
  // A fenced parent still closes its children's handles during descendant settlement.
  if (
    !caller?.detached ||
    caller.detached.aborted ||
    (req?.op !== 'close' && caller.canResume?.() === false)
  )
    throw Error('SQLite caller has exited');
  if (
    typeof req?.path !== 'string' ||
    !req.path.startsWith('/') ||
    req.path.includes('\0') ||
    normalizePath(req.path) !== req.path
  )
    throw Error('Invalid SQLite path');
  return { req, signal: caller.detached };
}

export interface SqliteLockHandle {
  path: string;
  signal: AbortSignal;
  ino: number;
  level: number;
  close: () => void;
}

export interface SqliteOwnerTable {
  readonly handles: Map<number, SqliteLockHandle>;
  readonly openedPaths: Set<string>;
  readonly epochSab: SharedArrayBuffer | null;
  nextId(): number;
  lock(file: SqliteLockHandle, level: number): number;
  currentEpoch(): number;
  bumpEpoch(): number;
}

export function createSqliteOwnerTable(): SqliteOwnerTable {
  const handles = new Map<number, SqliteLockHandle>();
  const openedPaths = new Set<string>();
  const epochSab =
    typeof SharedArrayBuffer === 'function' && globalThis.crossOriginIsolated !== false
      ? new SharedArrayBuffer(4)
      : null;
  const epochView = epochSab ? new Int32Array(epochSab) : null;
  let localEpoch = 1;
  if (epochView) Atomics.store(epochView, 0, 1);
  let next = 0;
  return {
    handles,
    openedPaths,
    epochSab,
    nextId: () => ++next,
    lock: (file, level) => lock(handles, file, level),
    currentEpoch: () => (epochView ? Atomics.load(epochView, 0) : localEpoch),
    bumpEpoch: () => {
      if (epochView) return (Atomics.add(epochView, 0, 1) + 1) | 0;
      localEpoch = (localEpoch + 1) | 0;
      return localEpoch;
    },
  };
}

// SQLite rollback file locks: NONE=0, SHARED=1, RESERVED=2, PENDING=3, EXCLUSIVE=4.
function lock(handles: Map<number, SqliteLockHandle>, file: SqliteLockHandle, level: number) {
  if (level !== 1 && level !== 2 && level !== 4) throw Error('Invalid SQLite lock level');
  if (level <= file.level) return 0;
  if (level > 1 && !file.level) throw Error('SQLite lock upgrade without SHARED');
  let other = 0;
  for (const h of handles.values())
    if (h !== file && h.ino === file.ino) other = Math.max(other, h.level);
  if (level === 1 ? other >= 3 : other >= 2) return 5;
  // An exclusive upgrade excludes new readers while earlier readers drain.
  if (level === 4 && other) {
    file.level = 3;
    return 5;
  }
  file.level = level;
  return 0;
}

/** One table beside the owner store. The open and its final existence check share a turn. */
export function installSqliteOwner(
  dispatcher: SyncRpcDispatcher,
  getFs: () => FsSync,
  guard?: VfsMutationGuard,
  sharedTable?: SqliteOwnerTable,
): SqliteOwnerTable {
  // Paths can be renamed or reused. Only the inode identifies competing locks.
  const table = sharedTable ?? createSqliteOwnerTable();
  const { handles } = table;
  const handle = (raw: unknown, caller?: SyncRpcCallerContext) => {
    // An upstream detach has already closed the entire subtree.
    if (caller?.detached?.aborted && (raw as Request)?.op === 'close') return 0;
    const { req, signal } = requestOf(raw, caller);
    const { path } = req;
    const fs = getFs();
    const mutate = (apply: () => number) =>
      guardVfsMutations(guard, [{ kind: 'write', path }], () => {
        signal.throwIfAborted();
        return apply();
      });
    if (req.op === 'open') {
      if (typeof req.create !== 'boolean' || typeof req.exclusive !== 'boolean')
        throw Error('Invalid SQLite flags');
      const open = () => {
        table.openedPaths.add(path);
        const stat = fs.statSyncOrNull(path);
        if (!stat) {
          if (!req.create) throw Error('Missing SQLite file');
          fs.writeFileSync(path, new Uint8Array());
          table.bumpEpoch();
        } else if (req.exclusive || !stat.isFile) throw Error('Cannot open SQLite file');
        const ino = (stat ?? fs.statSync(path)).metadata?.ino;
        if (ino === undefined) throw Error('SQLite requires file identity');
        return ino;
      };
      const register = (ino: number) => {
        signal.throwIfAborted();
        const id = table.nextId();
        const close = () => {
          signal.removeEventListener('abort', close);
          handles.delete(id);
        };
        handles.set(id, { path, signal, ino, level: 0, close });
        signal.addEventListener('abort', close, { once: true });
        return id;
      };
      // A guard can reject publication after applying the create.
      const ino = req.create && !fs.existsSync(path) ? mutate(open) : open();
      return typeof ino === 'number' ? register(ino) : ino.then(register);
    }
    if (req.op === 'delete') {
      // SQLite unlinks by path. Only our own wait for the guard needs the identity.
      const stat = fs.lstatSync(path);
      const ino = stat.metadata?.ino;
      if (stat.isDirectory || ino === undefined) throw Error('Cannot unlink SQLite journal');
      return guardVfsMutations(guard, [{ kind: 'rm', path }], () => {
        signal.throwIfAborted();
        if (fs.lstatSync(path).metadata?.ino !== ino) throw Error('SQLite journal replaced');
        fs.rmSync(path, { force: false });
        table.bumpEpoch();
        return fs.syncFile(path)?.then(() => 0) ?? 0;
      });
    }
    const file = handles.get(req.id);
    if (!file || file.path !== path || file.signal !== signal) throw Error('Unknown SQLite file');
    const current = () => {
      const stat = fs.statSync(path);
      if (stat.metadata?.ino !== file.ino) throw Error('SQLite file replaced');
      return stat;
    };
    switch (req.op) {
      case 'close':
        file.close();
        return 0;
      case 'read':
        current();
        return fs.readFileRangeSync(path, req.offset, req.length);
      case 'write':
        return mutate(() => {
          current();
          const n = fs.writeFileRangeSync(path, req.data, req.offset);
          table.bumpEpoch();
          return n;
        });
      case 'size':
        return current().size;
      case 'sync':
        current();
        return fs.syncFile(path)?.then(() => 0) ?? 0;
      case 'lock':
        current();
        return lock(handles, file, req.level);
      case 'reserved':
        current();
        for (const h of handles.values()) if (h.ino === file.ino && h.level >= 2) return 1;
        return 0;
      case 'unlock':
        if ((req.level !== 0 && req.level !== 1) || req.level > file.level)
          throw Error('Invalid SQLite unlock');
        file.level = req.level;
        return 0;
      case 'truncate':
        return mutate(() => {
          const { size } = req;
          if (!Number.isSafeInteger(size) || size < 0) throw Error('Invalid SQLite truncate');
          const old = current().size;
          if (old === undefined) throw Error('Missing SQLite size');
          if (size < old) fs.writeFileSync(path, fs.readFileRangeSync(path, 0, size));
          if (size > old) fs.writeFileRangeSync(path, new Uint8Array(1), size - 1);
          table.bumpEpoch();
          return 0;
        });
      default:
        throw Error('Invalid SQLite operation');
    }
  };
  dispatcher.register(METHOD, handle, { decodeBinaryRequest });
  return table;
}

/** Nested Workers share their parent's upstream attachment. Only the owner decides locks. */
export function installSqliteRelay(
  dispatcher: SyncRpcDispatcher,
  call: KernelSyncApi['call'],
  layout?: GuestLayout,
) {
  const clients = new WeakMap<AbortSignal, ReturnType<typeof sqliteControl>>();
  const handle = (raw: unknown, caller?: SyncRpcCallerContext) => {
    // An upstream detach has already closed the entire subtree.
    if (caller?.detached?.aborted && (raw as Request)?.op === 'close') return 0;
    const { req, signal } = requestOf(raw, caller);
    let forward = clients.get(signal);
    if (!forward) {
      forward = sqliteControl(call, signal, layout);
      clients.set(signal, forward);
    }
    return forward(req);
  };
  dispatcher.register(METHOD, handle, { decodeBinaryRequest });
}
