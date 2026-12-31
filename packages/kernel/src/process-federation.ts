/** A guest realm's calls to the ledger above it: names, payloads, a child's lease of a pid there. */

import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import { decodeIpcFrame, positivePid, rpcRecord, signalMask } from './process-control-frame.ts';
import type { ProcessListeningControl } from './process-handle.ts';
import type { ProcessFederationLease, ProcessRecord } from './process-record.ts';
import { rpcString, tableLine } from './process-snapshot.ts';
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
export const PROCESS_REPLACED_RPC = 'process.replaced';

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
    upstream.call(PROCESS_RESERVE_RPC, { command: tableLine(command), ppid, cwd }),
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
    caughtSignals(mask) {
      if (state === 'committed') upstream.call(PROCESS_CAUGHT_SIGNALS_RPC, { mask, pid });
    },
  };
}

export function rpcOwner(
  context: SyncRpcCallerContext | undefined,
  method: string,
): { readonly pid: number; readonly route: SyncRpcCallerContext } {
  return {
    pid: positivePid(context?.callerPid, `${method} caller`),
    route: context as SyncRpcCallerContext,
  };
}

/** `ESRCH`: a signal ended the parent, and its realm has been sent the word of it. */
export function childRefused(
  method: string,
  ppid: number,
  ownerPid: number,
  parent: ProcessRecord | undefined,
): Error {
  const error = new Error(`${method}: ppid ${ppid} is outside caller ${ownerPid}'s subtree`);
  return Object.assign(error, parent?.terminationRequested && { code: 'ESRCH' });
}

export function decodeProcessSettlement(payload: unknown): {
  readonly pid: number;
  readonly code: number | null;
  readonly signal: string | null;
} {
  const record = rpcRecord(payload, ['pid', 'code', 'signal'], PROCESS_SETTLE_RPC);
  const pid = positivePid(record.pid, 'process.settle pid');
  const code =
    record.code === null
      ? null
      : Number.isSafeInteger(record.code) && (record.code as number) >= 0
        ? (record.code as number)
        : (() => {
            throw new TypeError('process.settle code must be null or a non-negative integer');
          })();
  const signal = record.signal === null ? null : rpcString(record.signal, 'process.settle signal');
  if ((code === null) === (signal === null)) {
    throw new TypeError('process.settle requires exactly one of code or signal');
  }
  return { pid, code, signal };
}

export function decodeProcessListening(payload: unknown): ProcessListeningControl {
  const record = rpcRecord(payload, ['pid', 'ports', 'previewScope'], PROCESS_LISTENING_RPC);
  const pid = positivePid(record.pid, 'process.listening pid');
  const previewScope =
    record.previewScope === null
      ? undefined
      : rpcString(record.previewScope, 'process.listening previewScope');
  try {
    const frame = decodeIpcFrame({
      kind: 'control:listening',
      ports: record.ports,
      ...(previewScope === undefined ? {} : { previewScope }),
    });
    if (frame.kind !== 'control:listening') throw new TypeError('unreachable frame kind');
    return {
      pid,
      ports: [...frame.ports],
      ...(frame.previewScope
        ? {
            previewScope: frame.previewScope,
          }
        : {}),
    };
  } catch {
    throw new TypeError('process.listening ports must be unique valid TCP ports');
  }
}

export function decodeCaughtSignals(payload: unknown): {
  readonly mask: number;
  readonly pid?: number;
} {
  const own = !Object.hasOwn(payload as object, 'pid');
  const record = rpcRecord(payload, own ? ['mask'] : ['mask', 'pid'], PROCESS_CAUGHT_SIGNALS_RPC);
  const mask = signalMask(record.mask);
  return own ? { mask } : { mask, pid: positivePid(record.pid, 'process.caught-signals pid') };
}
