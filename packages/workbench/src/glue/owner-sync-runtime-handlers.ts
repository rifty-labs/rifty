import type { SyncRpcDispatcher } from '@riftydev/kernel';
import { installRuntimeJsFsHandlers } from '@riftydev/runtime-js/internal';
import {
  type StartSyncNode,
  installRuntimeJsExecSyncHandler,
} from '@riftydev/runtime-js/ipc/exec-sync-handler';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { withFramelessVfsErrors } from '@riftydev/vfs/internal';

/** Serve one authoritative VFS and synchronous children to the Workers this realm starts. */
export function installOwnerSyncRuntimeHandlers(
  dispatcher: SyncRpcDispatcher,
  getVfs: () => FsSync,
  mutationGuard?: VfsMutationGuard,
  startNode?: StartSyncNode,
): void {
  installRuntimeJsFsHandlers(framelessReplies(dispatcher), getVfs, mutationGuard);
  installRuntimeJsExecSyncHandler(dispatcher, startNode);
}

/**
 * A fs handler's failure leaves as the error's fields (the dispatcher's `errorToShape`): what its
 * call makes synchronously takes no frames. A child's start (`execSync`) is not one of these.
 */
const framelessReplies = (
  dispatcher: Pick<SyncRpcDispatcher, 'register'>,
): Pick<SyncRpcDispatcher, 'register'> => ({
  register: (method, handler, options) =>
    dispatcher.register(
      method,
      (payload, caller) => withFramelessVfsErrors(() => handler(payload, caller)),
      options,
    ),
});
