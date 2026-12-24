/** A guest realm's calls to the ledger above it: the RPC names and a child's lease of a pid there. */

import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import { positivePid } from './process-control-frame.ts';
import type { ProcessFederationLease } from './process-record.ts';
import { readKernelSyncApi } from './shared-globals.ts';

export const PROCESS_RESERVE_RPC = 'process.reserve';
export const PROCESS_COMMIT_RPC = 'process.commit';
export const PROCESS_ABORT_RPC = 'process.abort';
export const PROCESS_SETTLE_RPC = 'process.settle';
export const PROCESS_LISTENING_RPC = 'process.listening';
export const PROCESS_PEER_DEATH_RPC = 'process.peer-death';
export const PROCESS_SNAPSHOT_RPC = 'process.snapshot';
export const PROCESS_SIGNAL_RPC = 'process.signal';
export const PROCESS_CAUGHT_SIGNALS_RPC = 'process.caught-signals';

export function callRequiredUpstream(method: string, payload: unknown): unknown {
  const upstream = readKernelSyncApi();
  if (upstream === null) throw new Error(`${method}: upstream authority is unavailable`);
  return upstream.call(method, payload);
}

export function reserveProcessFederation(
  enabled: boolean,
  command: string,
  ppid: number,
  cwd: string,
): ProcessFederationLease | null {
  if (!enabled) return null;
  const upstream = readKernelSyncApi();
  if (upstream === null) {
    throw new Error('process federation requested without an upstream kernel authority');
  }
  const pid = positivePid(
    upstream.call(PROCESS_RESERVE_RPC, { command, ppid, cwd }),
    'process.reserve reply',
  );
  let state: 'reserved' | 'committed' | 'closed' = 'reserved';
  return {
    pid,
    commit(hosted = false) {
      if (state !== 'reserved') return;
      upstream.call(PROCESS_COMMIT_RPC, hosted ? { pid, hosted } : { pid });
      state = 'committed';
    },
    abort() {
      if (state !== 'reserved') return;
      state = 'closed';
      upstream.call(PROCESS_ABORT_RPC, { pid });
    },
    settle(code, signal) {
      if (state !== 'committed') return;
      state = 'closed';
      upstream.call(PROCESS_SETTLE_RPC, { pid, code, signal });
    },
    peerDeath(error) {
      if (state !== 'committed') return;
      state = 'closed';
      upstream.call(PROCESS_PEER_DEATH_RPC, { pid, message: error.message });
    },
    listening(control) {
      if (state !== 'committed') return;
      upstream.call(PROCESS_LISTENING_RPC, {
        pid,
        ports: control.ports,
        previewScope: control.previewScope ?? null,
      });
    },
  };
}

/** The process that calls, as its ring's attachment names it. */
export function rpcOwner(
  context: SyncRpcCallerContext | undefined,
  method: string,
): { readonly pid: number; readonly route: SyncRpcCallerContext } {
  return {
    pid: positivePid(context?.callerPid, `${method} caller`),
    route: context as SyncRpcCallerContext,
  };
}
