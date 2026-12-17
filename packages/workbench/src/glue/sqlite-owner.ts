import type { KernelSyncApi, SyncRpcCallerContext, SyncRpcDispatcher } from '@riftydev/kernel';
import {
  type FsSync,
  type VfsMutationGuard,
  guardVfsMutations,
  normalizePath,
} from '@riftydev/vfs';
import { type GuestLayout, resolveGuestPath } from '../workers/guest-layout.ts';

const METHOD = 'sqlite.file';
type Request = { path: string } & (
  | { op: 'open'; create: boolean; exclusive: boolean }
  | { op: 'truncate'; id: number; size: number }
  | { op: 'lock' | 'unlock'; id: number; level: number }
  | { op: 'reserved' | 'close'; id: number }
);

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
  return (request: Request): number => {
    let req = request;
    if (layout) {
      const resolved = resolveGuestPath(layout, req.path);
      if (resolved.kind !== 'mount') throw Error('Unmapped SQLite path');
      req = { ...req, path: resolved.owner };
    }
    if (req.op !== 'open' && open.get(req.id) !== req.path) throw Error('Unknown SQLite file');
    const result = call(METHOD, req) as number;
    if (req.op === 'open') open.set(result, req.path);
    if (req.op === 'close') open.delete(req.id);
    return result;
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

interface Handle {
  path: string;
  signal: AbortSignal;
  ino: number;
  level: number;
  close: () => void;
}

// SQLite rollback file locks: NONE=0, SHARED=1, RESERVED=2, PENDING=3, EXCLUSIVE=4.
function lock(handles: Map<number, Handle>, file: Handle, level: number) {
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
  fs: FsSync,
  guard?: VfsMutationGuard,
) {
  // Paths can be renamed or reused. Only the inode identifies competing locks.
  const handles = new Map<number, Handle>();
  let nextId = 0;
  dispatcher.register(METHOD, (raw, caller) => {
    // An upstream detach has already closed the entire subtree.
    if (caller?.detached?.aborted && (raw as Request)?.op === 'close') return 0;
    const { req, signal } = requestOf(raw, caller);
    const { path } = req;
    const mutate = (apply: () => number) =>
      guardVfsMutations(guard, [{ kind: 'write', path }], () => {
        signal.throwIfAborted();
        return apply();
      });
    if (req.op === 'open') {
      if (typeof req.create !== 'boolean' || typeof req.exclusive !== 'boolean')
        throw Error('Invalid SQLite flags');
      const open = () => {
        const stat = fs.statSyncOrNull(path);
        if (!stat) {
          if (!req.create) throw Error('Missing SQLite file');
          fs.writeFileSync(path, new Uint8Array());
        } else if (req.exclusive || !stat.isFile) throw Error('Cannot open SQLite file');
        const ino = (stat ?? fs.statSync(path)).metadata?.ino;
        if (ino === undefined) throw Error('SQLite requires file identity');
        return ino;
      };
      const register = (ino: number) => {
        signal.throwIfAborted();
        const id = ++nextId;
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
          return 0;
        });
      default:
        throw Error('Invalid SQLite operation');
    }
  });
}

/** Nested Workers share their parent's upstream attachment. Only the owner decides locks. */
export function installSqliteRelay(
  dispatcher: SyncRpcDispatcher,
  call: KernelSyncApi['call'],
  layout?: GuestLayout,
) {
  const clients = new WeakMap<AbortSignal, ReturnType<typeof sqliteControl>>();
  dispatcher.register(METHOD, (raw, caller) => {
    // An upstream detach has already closed the entire subtree.
    if (caller?.detached?.aborted && (raw as Request)?.op === 'close') return 0;
    const { req, signal } = requestOf(raw, caller);
    let forward = clients.get(signal);
    if (!forward) {
      forward = sqliteControl(call, signal, layout);
      clients.set(signal, forward);
    }
    return forward(req);
  });
}
