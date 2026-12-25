/**
 * The realm's sync RPC handler table and the frame codecs, without ProcessManager or Worker stdio
 * (the root, `./internal`): a start graph that runs no process imports only these (ADR-0620).
 */
export { getKernelHandlers } from './ipc/kernel-dispatcher.ts';
export type { SyncRpcHandlers } from './ipc/sync-handlers.ts';
export {
  decodeReply,
  decodeRequest,
  encodeBinaryReply,
  encodeBinaryRequest,
  encodeReply,
  encodeRequest,
  isFileCall,
} from './ipc/sync-rpc.ts';
