/** One process of the table, whichever tier runs it, and the lease that publishes it upstream. */

import type { SignalName } from '@riftydev/io';
import type { EventEmitter } from './internal/event-emitter.ts';
import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import type {
  ProcessHandle,
  ProcessListeningControl,
  WorkerProcessHandle,
} from './process-handle.ts';
import type { SignalDelivery } from './process-signals.ts';
import type { SpawnWorkerSpec } from './spawn-worker.ts';
import type { WorkerStdioOutputReceiver } from './worker-stdio-drain.ts';

export interface PhysicalStdio {
  readonly context: SyncRpcCallerContext;
  readonly entry: SpawnWorkerSpec['entry'];
  readonly receiver: WorkerStdioOutputReceiver;
  readonly revokeInheritedInput?: () => void;
  project(stream: 'stdout' | 'stderr', bytes: Uint8Array): void;
  child?: WorkerProcessHandle;
  size?: readonly [number, number];
}

export interface ProcessRecord {
  stdio?: PhysicalStdio;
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
  /** The signals it listens for ({@link signalBit}), where the process says it. */
  caughtSignals?: number;
  /** Runs the process's listener for `signal`: false when it has none. */
  catchSignal?(signal: SignalName): boolean;
  /** It died of this signal; it stays in the table until the descendants that caught it are gone. */
  dyingOf?: SignalName;
  /** Stops its program: here, or in the realm that runs it and the realms between. */
  announceDying?(signal: SignalName): void;
  fail(code: number): boolean;
  peerFail(error: Error): boolean;
}

/** A borrowed read must stop taking bytes as soon as its caller can no longer resume. */
export function fenceWorker(record: ProcessRecord): void {
  record.terminationRequested = true;
  record.stdio?.revokeInheritedInput?.();
}

export interface ProcessFederationLease {
  readonly pid: number;
  commit(): void;
  abort(): void;
  settle(code: number | null, signal: string | null): void;
  peerDeath(error: Error): void;
  listening(control: ProcessListeningControl): void;
  caughtSignals(mask: number): void;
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
  callerRecord(caller: SyncRpcCallerContext): ProcessRecord | undefined;
  realmEnding(): boolean;
  killRecordTree(record: ProcessRecord, signal: string): boolean;
  readonly signals: SignalDelivery;
  failRecord(record: ProcessRecord, code: number): boolean;
  terminateDescendants(pid: number, signal: string): void;
  retireOwnerDescendants(record: ProcessRecord, error: Error): void;
  retire(record: ProcessRecord, emitters: EventEmitter[]): boolean;
  finalize(record: ProcessRecord, handle: ProcessHandle, emitters: EventEmitter[]): void;
  finishSettlement(record: ProcessRecord, errors: unknown[], publish: () => void): void;
  startWorker(
    command: string,
    spec: SpawnWorkerSpec,
    ppid: number,
    options: { readonly federated: boolean },
    inherited: PhysicalStdio,
  ): WorkerProcessHandle;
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
  readonly inherited?: PhysicalStdio;
}
