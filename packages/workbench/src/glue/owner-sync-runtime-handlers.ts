import type { SyncRpcDispatcher } from '@riftydev/kernel';
import { FS_METHODS, installRuntimeJsFsHandlers } from '@riftydev/runtime-js/internal';
import {
  type StartSyncNode,
  installRuntimeJsExecSyncHandler,
} from '@riftydev/runtime-js/ipc/exec-sync-handler';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { withFramelessVfsErrors } from '@riftydev/vfs/internal';

/**
 * The fs methods whose call is one store read: what it throws is the reply, which carries the
 * error's fields only (the dispatcher's `errorToShape`), and nothing on the way keeps it. Its
 * `VfsError`s take no frames. A write, an open or an fd call can reach the mutation guard, a
 * caller's table or the owner's fatal edge: not here.
 */
export const FRAMELESS_FS_READS: ReadonlySet<string> = new Set([
  FS_METHODS.exists,
  FS_METHODS.stat,
  FS_METHODS.statOrNull,
  FS_METHODS.lstat,
  FS_METHODS.readdir,
  FS_METHODS.readFileHead,
  FS_METHODS.readChunk,
  FS_METHODS.readlink,
  FS_METHODS.realpath,
]);

/** Serve one authoritative VFS and synchronous children to the Workers this realm starts. */
export function installOwnerSyncRuntimeHandlers(
  dispatcher: SyncRpcDispatcher,
  getVfs: () => FsSync,
  mutationGuard?: VfsMutationGuard,
  startNode?: StartSyncNode,
): void {
  installRuntimeJsFsHandlers(
    {
      register: (method, handler, options) =>
        dispatcher.register(
          method,
          FRAMELESS_FS_READS.has(method)
            ? (payload, caller) => withFramelessVfsErrors(() => handler(payload, caller))
            : handler,
          options,
        ),
    },
    getVfs,
    mutationGuard,
  );
  installRuntimeJsExecSyncHandler(dispatcher, startNode);
}
