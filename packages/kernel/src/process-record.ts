/** One process of the table, whichever tier runs it, and the lease that publishes it upstream. */

import type { SignalName } from '@riftydev/io';
import type { EventEmitter } from './internal/event-emitter.ts';
import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import type { ProcessHandle, ProcessListeningControl } from './process-handle.ts';
import type { SpawnWorkerSpec } from './spawn-worker.ts';

export interface ProcessRecord {
  /** A Worker's terminal size since its start, and the child it waits for, blocked on its ring. */
  terminalSize?: readonly [cols: number, rows: number];
  onResize?(cols: number, rows: number): void;
  readonly pid: number;
  readonly ppid: number;
  readonly treeParentPid: number;
  readonly published: boolean;
  readonly upstreamAuthority: boolean;
  readonly physicalRoute?: SyncRpcCallerContext;
  readonly remoteOwnerPid?: number;
  readonly remoteOwnerRoute?: SyncRpcCallerContext;
  remoteListening: boolean;
  readonly command: string;
  /** Not a guest's: no guest may signal it. */
  readonly hostOwned: boolean;
  /** Per-ADR-0019: cwd is owned here; children inherit a snapshot. */
  cwd: string;
  exitCode: number | null;
  signalCode: string | null;
  /** Outgoing message bus: parent → child. */
  readonly parentToChild: EventEmitter;
  /** Handle for the parent side. Late-bound in {@link ProcessManager.spawn}. */
  handle: ProcessHandle | null;
  readonly abortController: AbortController;
  terminationRequested: boolean;
  terminate(signal: string, afterDescendants?: Promise<void>): boolean;
  /** A Worker's: a SIGKILL after its accepted end ends a cut still waiting on a dead writer. */
  killPendingCut?(): boolean;
  /** Runs the process's listener for `signal`: false when it has none. */
  catchSignal?(signal: SignalName): boolean;
  fail(code: number): boolean;
  peerFail(error: Error): boolean;
}

/** `pid` runs in a Worker this realm started, or under one: that Worker's program, not this realm's. */
export function runsUnderWorker(table: ReadonlyMap<number, ProcessRecord>, pid: number): boolean {
  let record = table.get(pid);
  while (record !== undefined && record.physicalRoute === undefined)
    record = table.get(record.ppid);
  return record !== undefined;
}

export interface ProcessFederationLease {
  readonly pid: number;
  commit(): void;
  abort(): void;
  settle(code: number | null, signal: string | null): void;
  peerDeath(error: Error): void;
  listening(control: ProcessListeningControl): void;
}

export function throwCollectedErrors(label: string, errors: readonly unknown[]): void {
  if (errors.length === 0) return;
  if (errors.length === 1) throw errors[0];
  throw new AggregateError(errors, `${label}: ${errors.map((error) => String(error)).join('; ')}`);
}

/** The table's side of a Worker process: everything both tiers' processes share. */
export interface WorkerProcessTable {
  admit(record: ProcessRecord): void;
  isLive(record: ProcessRecord): boolean;
  realmEnding(): boolean;
  killRecordTree(record: ProcessRecord, signal: string): boolean;
  signalRecord(record: ProcessRecord, signal: SignalName): boolean;
  failRecord(record: ProcessRecord, code: number): boolean;
  terminateDescendants(pid: number, signal: string): void;
  retireOwnerDescendants(record: ProcessRecord, error: Error): void;
  retire(record: ProcessRecord, emitters: EventEmitter[]): boolean;
  finalize(record: ProcessRecord, handle: ProcessHandle, emitters: EventEmitter[]): void;
  finishSettlement(record: ProcessRecord, errors: unknown[], publish: () => void): void;
}

/** A child the table admitted: its identity is settled, its realm not started. */
export interface WorkerProcessLaunch {
  readonly command: string;
  readonly spec: SpawnWorkerSpec;
  readonly pid: number;
  readonly ppid: number;
  readonly treeParentPid: number;
  /** A thread keeps its process's identity and stays out of the table. */
  readonly published: boolean;
  readonly hostOwned: boolean;
  readonly federation: ProcessFederationLease | null;
  /** This realm's own program asked for it, not one it answers for. */
  readonly ownChild: boolean;
}
