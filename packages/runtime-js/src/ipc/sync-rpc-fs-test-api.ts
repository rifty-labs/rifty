import {
  FS_METHODS,
  decodeFsReadRangeRequest,
  decodeFsWriteChunkRequest,
  decodeFsWriteRangeRequest,
} from './fs-rpc-protocol.ts';
import {
  type SyncBinaryCall,
  type SyncCall,
  SyncRpcFsSync,
  installRemoteSyncFs,
} from './sync-rpc-fs.ts';

export interface FsTestSyncApi {
  readonly call: SyncCall;
  readonly callBinary: SyncBinaryCall;
}

/** Strict two-operation test adapter; no callable/legacy fallback shape. */
export function fsTestSyncApi(call: SyncCall): FsTestSyncApi {
  return {
    call,
    callBinary(method, payload) {
      if (method === FS_METHODS.readChunk || method === FS_METHODS.fdRead)
        return call(method, decodeFsReadRangeRequest(payload));
      if (method === FS_METHODS.writeRange || method === FS_METHODS.fdWrite)
        return call(method, decodeFsWriteRangeRequest(payload));
      if (method === FS_METHODS.writeChunk) return call(method, decodeFsWriteChunkRequest(payload));
      return call(method, {
        path: new TextDecoder('utf-8', { fatal: true }).decode(payload),
      });
    },
  };
}

export function createTestSyncRpcFs(call: SyncCall): SyncRpcFsSync {
  const api = fsTestSyncApi(call);
  return new SyncRpcFsSync(api.call, api.callBinary);
}

export function installTestSyncRpcFs(call: SyncCall): SyncRpcFsSync {
  const api = fsTestSyncApi(call);
  return installRemoteSyncFs(api.call, api.callBinary);
}
