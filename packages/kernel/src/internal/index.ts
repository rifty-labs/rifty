/** Child endpoints shared with runtime-js, outside the public kernel API. */
export { createChildOutput } from '../child-output.ts';
export { bindPortAsWritable } from '../worker-stdin-writer.ts';
export { WorkerInput } from '../worker-stdin.ts';
export { END_HOSTED_THREAD_RPC } from '../hosted-worker.ts';
export { getKernelHandlers } from '../ipc/kernel-dispatcher.ts';
export type { SyncRpcHandlers } from '../ipc/sync-handlers.ts';
export { isIgnoredByDefault, signalBit } from '../process-signals.ts';
/** ADR-0628: the VFS metadata mirror a realm's spawns inherit (Workbench owner and guests). */
export { borrowWorkerInput } from '../worker-stdin-rpc.ts';
export { inheritVfsMirrors, markSyncRequestRoot } from '../spawn-worker.ts';
