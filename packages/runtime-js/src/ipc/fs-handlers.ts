/**
 * Owner-side `fs.*` sync-RPC handlers (ADR-0150): supervised child CLIs read
 * the single owned store over sync-RPC; owner stays a free async supervisor.
 * Mirror of
 * `installRuntimeJsExecSyncHandler`: register handlers on the kernel dispatcher
 * that read/write the owner's `syncMirror()` so a supervised child reads the
 * one owned store. Reads reply with raw bytes, writes send them (binary
 * frames). Both chunk under the 1 MiB ring.
 */

import type { SyncRpcCallerContext, SyncRpcDispatcher } from '@riftydev/kernel';
import type { FsSync, VfsDirent, VfsMutationGuard, VfsMutationIntent } from '@riftydev/vfs';
import { guardVfsMutations } from '@riftydev/vfs/internal';
import { linkStore, retainOwner, storeSpace } from '@riftydev/vfs/internal';
import { installFsFdHandlers } from './fs-fd-handlers.ts';
import {
  FS_METHODS,
  type FsStatShape,
  type FsWriteChunkRequest,
  decodeFsPathRequest,
  decodeFsReadRangeRequest,
  decodeFsWriteChunkRequest,
  decodeFsWriteRangeRequest,
  readFileHeadReplyOf,
} from './fs-rpc-protocol.ts';

export type VfsAccessor = () => FsSync;

type Req = Record<string, unknown>;
const str = (r: Req, k: string): string => {
  const v = r[k];
  if (typeof v !== 'string') throw new TypeError(`fs handler: ${k} must be a string`);
  return v;
};
const num = (r: Req, k: string): number => {
  const v = r[k];
  if (typeof v !== 'number') throw new TypeError(`fs handler: ${k} must be a number`);
  return v;
};
/** An optional create mode. */
const modeOf = (r: Req): number | undefined => {
  const v = r.mode;
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number') throw new TypeError('fs handler: mode must be a number');
  return v;
};
const obj = (v: unknown): Req => {
  if (typeof v !== 'object' || v === null)
    throw new TypeError('fs handler: payload must be an object');
  return v as Req;
};

/** Applied after the guard's turn, unless its caller has ended meanwhile: nothing outlives that end. */
function applyMutation(
  guard: VfsMutationGuard | undefined,
  caller: SyncRpcCallerContext | undefined,
  intent: VfsMutationIntent,
  apply: () => void,
): null | Promise<null> {
  return guardVfsMutations(guard, [intent], () => {
    caller?.detached?.throwIfAborted();
    apply();
    return null;
  });
}

/**
 * Register all `fs.*` sync-RPC handlers on `dispatcher`. The `getVfs` accessor
 * is called per-request so the owner can swap the mirror after boot without
 * re-registering. `mutationGuard` lets the host serialize writes with its own
 * policy; it receives the shared path-only intent and the real handler body.
 * `writes` counts the writes of that store (ADR-0701); without it callers look at every poll.
 * TSDoc mirrors `FsSync` — see `@riftydev/vfs` for contracts.
 */
export function installRuntimeJsFsHandlers(
  dispatcher: Pick<SyncRpcDispatcher, 'register'>,
  realmVfs: VfsAccessor,
  mutationGuard?: VfsMutationGuard,
  writes: () => number | null = () => null,
): void {
  // The store, links unresolved: the caller's realm follows them in its own namespace (ADR-0596).
  const getVfs = (): FsSync => linkStore(realmVfs());
  installFsFdHandlers(dispatcher, getVfs, mutationGuard);
  dispatcher.register(FS_METHODS.writes, () => writes());
  dispatcher.register(FS_METHODS.space, () => storeSpace());
  dispatcher.register(FS_METHODS.exists, (p) => getVfs().existsSync(str(obj(p), 'path')), {
    decodeBinaryRequest: decodeFsPathRequest,
  });
  dispatcher.register(
    FS_METHODS.stat,
    (p) => getVfs().statSync(str(obj(p), 'path')) as FsStatShape,
    { decodeBinaryRequest: decodeFsPathRequest },
  );
  dispatcher.register(
    FS_METHODS.statOrNull,
    (p) => getVfs().statSyncOrNull(str(obj(p), 'path')) as FsStatShape | null,
    { decodeBinaryRequest: decodeFsPathRequest },
  );
  dispatcher.register(FS_METHODS.readdir, (p): VfsDirent[] => [
    ...getVfs().readdirSync(str(obj(p), 'path')),
  ]);

  // One current owner read carries total size + first chunk (ADR-0365). A relay
  // (nested Worker's dispatcher) forwards the request as-is: one upstream request.
  dispatcher.register(
    FS_METHODS.readFileHead,
    (p): Uint8Array => readFileHeadReplyOf(getVfs(), str(obj(p), 'path')),
    { decodeBinaryRequest: decodeFsPathRequest },
  );

  // Binary reply: one positional read of the current file (ADR-0576); a relay's
  // SyncRpcFsSync forwards it as one upstream exchange.
  dispatcher.register(
    FS_METHODS.readChunk,
    (p): Uint8Array => {
      const r = obj(p);
      return getVfs().readFileRangeSync(str(r, 'path'), num(r, 'offset'), num(r, 'length'));
    },
    { decodeBinaryRequest: decodeFsReadRangeRequest },
  );

  // Write: truncate creates/replaces; later chunks append their bytes alone (ADR-0576 §2).
  dispatcher.register(
    FS_METHODS.writeChunk,
    (p, caller): null | Promise<null> => {
      const { path, truncate, mode, data } = p as FsWriteChunkRequest;
      // Binary only: a JSON request skips `decodeFsWriteChunkRequest`; refused before the guard.
      if (
        typeof path !== 'string' ||
        typeof truncate !== 'boolean' ||
        (mode !== undefined && typeof mode !== 'number') ||
        !(data instanceof Uint8Array)
      )
        throw new TypeError('fs.writeChunk: request must be a binary body');
      return applyMutation(mutationGuard, caller, { kind: 'write', path }, () => {
        const vfs = getVfs();
        if (truncate || !vfs.existsSync(path)) vfs.writeFileSync(path, data, mode);
        else vfs.writeFileRangeSync(path, data, null);
      });
    },
    { decodeBinaryRequest: decodeFsWriteChunkRequest },
  );

  // ADR-0576 §2: one positional store call per exchange; replies the offset after the bytes.
  dispatcher.register(
    FS_METHODS.writeRange,
    (p, caller): number | Promise<number> => {
      const { path, position, data } = p as ReturnType<typeof decodeFsWriteRangeRequest>;
      return guardVfsMutations(mutationGuard, [{ kind: 'write', path }], () => {
        // Detach releases SQLite locks. A delayed page or journal removal must not outlive them.
        caller?.detached?.throwIfAborted();
        return getVfs().writeFileRangeSync(path, data, position);
      });
    },
    { decodeBinaryRequest: decodeFsWriteRangeRequest },
  );

  // `fsync`: the caller blocks until the store's durability promise settles (a rejection is its error).
  dispatcher.register(
    FS_METHODS.fsync,
    // No promise without one from the store: a relaying parent may have no event loop to spare.
    (p): null | Promise<null> =>
      getVfs()
        .syncFile(str(obj(p), 'path'))
        ?.then(() => null) ?? null,
    { decodeBinaryRequest: decodeFsPathRequest },
  );

  dispatcher.register(FS_METHODS.mkdir, (p, caller): null | Promise<null> => {
    const r = obj(p);
    const path = str(r, 'path');
    const recursive = r.recursive === true;
    const mode = modeOf(r);
    return applyMutation(mutationGuard, caller, { kind: 'mkdir', path }, () => {
      getVfs().mkdirSync(path, { recursive, mode });
    });
  });
  dispatcher.register(FS_METHODS.rm, (p, caller): null | Promise<null> => {
    const r = obj(p);
    const path = str(r, 'path');
    const recursive = r.recursive === true;
    const force = r.force === true;
    return applyMutation(mutationGuard, caller, { kind: 'rm', path }, () => {
      getVfs().rmSync(path, { recursive, force });
    });
  });
  dispatcher.register(FS_METHODS.rename, (p, caller): null | Promise<null> => {
    const r = obj(p);
    const sourcePath = str(r, 'src');
    const targetPath = str(r, 'dst');
    return applyMutation(mutationGuard, caller, { kind: 'rename', sourcePath, targetPath }, () => {
      getVfs().renameSync(sourcePath, targetPath);
    });
  });
  dispatcher.register(FS_METHODS.utimes, (p, caller): null | Promise<null> => {
    const r = obj(p);
    const path = str(r, 'path');
    const atimeMs = num(r, 'atimeMs');
    const mtimeMs = num(r, 'mtimeMs');
    return applyMutation(mutationGuard, caller, { kind: 'utimes', path }, () => {
      getVfs().utimes(path, atimeMs, mtimeMs);
    });
  });
  dispatcher.register(FS_METHODS.copyFile, (p, caller): null | Promise<null> => {
    const r = obj(p);
    const sourcePath = str(r, 'src');
    const targetPath = str(r, 'dst');
    return applyMutation(mutationGuard, caller, { kind: 'copy', sourcePath, targetPath }, () => {
      getVfs().copyFileSync(sourcePath, targetPath);
    });
  });
  dispatcher.register(FS_METHODS.cp, (p, caller): null | Promise<null> => {
    const r = obj(p);
    const sourcePath = str(r, 'src');
    const targetPath = str(r, 'dst');
    const recursive = r.recursive === true;
    return applyMutation(mutationGuard, caller, { kind: 'copy', sourcePath, targetPath }, () => {
      getVfs().cpSync(sourcePath, targetPath, { recursive });
    });
  });
  dispatcher.register(
    FS_METHODS.lstat,
    (p) => getVfs().lstatSync(str(obj(p), 'path')) as FsStatShape,
  );
  dispatcher.register(FS_METHODS.readlink, (p) => getVfs().readlinkSync(str(obj(p), 'path')));
  dispatcher.register(FS_METHODS.realpath, (p) => getVfs().realpathSync(str(obj(p), 'path')));
  dispatcher.register(FS_METHODS.symlink, (p, caller): null | Promise<null> => {
    const r = obj(p);
    const target = str(r, 'target');
    const path = str(r, 'path');
    return applyMutation(mutationGuard, caller, { kind: 'symlink', path }, () => {
      getVfs().symlinkSync(target, path);
    });
  });
  dispatcher.register(FS_METHODS.retainOwner, (p, caller): null | Promise<null> => {
    const path = str(obj(p), 'path');
    return applyMutation(mutationGuard, caller, { kind: 'chmod', path }, () =>
      retainOwner(getVfs(), path),
    );
  });
  dispatcher.register(FS_METHODS.chmod, (p, caller): null | Promise<null> => {
    const r = obj(p);
    const path = str(r, 'path');
    const mode = num(r, 'mode');
    return applyMutation(mutationGuard, caller, { kind: 'chmod', path }, () => {
      getVfs().chmodSync(path, mode);
    });
  });
  dispatcher.register(FS_METHODS.lutimes, (p, caller): null | Promise<null> => {
    const r = obj(p);
    const path = str(r, 'path');
    const atimeMs = num(r, 'atimeMs');
    const mtimeMs = num(r, 'mtimeMs');
    return applyMutation(mutationGuard, caller, { kind: 'utimes', path }, () => {
      getVfs().lutimesSync(path, atimeMs, mtimeMs);
    });
  });
}
