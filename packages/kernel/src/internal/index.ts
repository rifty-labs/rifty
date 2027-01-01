/** Child endpoints shared with runtime-js, outside the public kernel API. */
export { createChildOutput } from '../child-output.ts';
export { bindPortAsWritable } from '../worker-stdin-writer.ts';
export { WorkerInput } from '../worker-stdin.ts';
export { getKernelHandlers } from '../ipc/kernel-dispatcher.ts';
export type { SyncRpcHandlers } from '../ipc/sync-handlers.ts';
export { isIgnoredByDefault, signalBit } from '../process-signals.ts';
export {
  REAP_AFTER_MS,
  REAP_AFTER_TURNS,
  heardByLoop,
  isZombie,
  reapChildren,
} from '../process-reap.ts';
export { assertGuestAlive, atGuestDeath, guestDied, isGuestDead } from '../shared-globals.ts';
/** ADR-0628: the VFS mirrors a realm's spawns inherit (Workbench owner and guests). */
export { borrowWorkerInput } from '../worker-stdin-rpc.ts';
export { inheritVfsMirrors } from '../spawn-worker.ts';
export { KERNEL_LAST_WORKER_END_KEY, lastWorkerEnd, noteWorkerEnd } from '../shared-globals.ts';
export { setProcessTitle } from '../process-snapshot.ts';
