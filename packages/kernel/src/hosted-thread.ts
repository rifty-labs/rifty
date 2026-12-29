/**
 * A `worker_threads` thread whose Worker the caller started itself (no isolation): in the table as a
 * kernel thread is, out of sight, under its process. The table ends it with that process, and knows
 * by its route whose the children are that it starts.
 */
import { EventEmitter } from './internal/event-emitter.ts';
import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import type { ProcessRoute } from './process-handle.ts';
import type { ProcessRecord, WorkerProcessTable } from './process-record.ts';

export interface HostedThread {
  /** Its process's. */
  readonly pid: number;
  readonly ppid: number;
  readonly cwd: string;
  /** What its calls come by. */
  readonly context: SyncRpcCallerContext;
  readonly route: ProcessRoute;
  /** Its process ends. */
  end(): void;
}

/** Returns what takes it out again, with the children it started. */
export function hostThread(table: WorkerProcessTable, thread: HostedThread): () => void {
  const { pid, ppid, cwd, context, route, end } = thread;
  const parentToChild = new EventEmitter();
  const record: ProcessRecord = {
    pid,
    ppid,
    treeParentPid: pid,
    published: false,
    upstreamAuthority: false,
    physicalRoute: context,
    command: 'worker_threads',
    hostOwned: false,
    cwd,
    exitCode: null,
    signalCode: null,
    parentToChild,
    handle: null,
    route,
    abortController: new AbortController(),
    terminationRequested: false,
    terminate() {
      record.terminationRequested = true;
      end();
      return true;
    },
    fail: () => false,
    peerFail: () => false,
  };
  table.admit(record);
  return () => void table.retire(record, [parentToChild]);
}
