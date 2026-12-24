import type { SyncRpcDispatcher } from '@riftydev/kernel';
import { installRuntimeJsFsHandlers } from '@riftydev/runtime-js/internal';
import {
  type StartSyncNode,
  installRuntimeJsExecSyncHandler,
} from '@riftydev/runtime-js/ipc/exec-sync-handler';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';

/** Serve one authoritative VFS and synchronous children to the Workers this realm starts. */
export function installOwnerSyncRuntimeHandlers(
  dispatcher: SyncRpcDispatcher,
  getVfs: () => FsSync,
  mutationGuard?: VfsMutationGuard,
  startNode?: StartSyncNode,
): void {
  installRuntimeJsFsHandlers(dispatcher, getVfs, mutationGuard);
  installRuntimeJsExecSyncHandler(dispatcher, startNode);
}
