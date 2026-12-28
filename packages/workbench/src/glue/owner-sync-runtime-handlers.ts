import type { SyncRpcDispatcher } from '@riftydev/kernel';
import { installRuntimeJsFsHandlers } from '@riftydev/runtime-js/internal';
import {
  type StartSyncNode,
  installRuntimeJsExecSyncHandler,
} from '@riftydev/runtime-js/ipc/exec-sync-handler';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { writeCount } from '@riftydev/vfs/internal';

/** Serve one authoritative VFS and synchronous children to the Workers this realm starts. */
export function installOwnerSyncRuntimeHandlers(
  dispatcher: SyncRpcDispatcher,
  getVfs: () => FsSync,
  mutationGuard?: VfsMutationGuard,
  startNode?: StartSyncNode,
): void {
  installRuntimeJsFsHandlers(dispatcher, getVfs, mutationGuard, writeCount);
  installRuntimeJsExecSyncHandler(dispatcher, startNode);
}
