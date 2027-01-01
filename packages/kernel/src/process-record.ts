/** One process of the table, whichever tier runs it, and the lease that publishes it upstream. */

import type { SignalName } from '@riftydev/io';
import type { EventEmitter } from './internal/event-emitter.ts';
import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import type { ProcessHandle, ProcessListeningControl, ProcessRoute } from './process-handle.ts';
import type { Zombie } from './process-reap.ts';
import type { SignalDelivery, SignalOutcome } from './process-signals.ts';
import type { SpawnWorkerSpec } from './spawn-worker.ts';

/**
 * How long an ordered kill waits for its federated descendants' settlement
 * proof before cutting the owner anyway. Generous next to the message
 * round-trips the proof needs, short enough that Ctrl-C stays a kill.
 */
export const DESCENDANT_SETTLEMENT_DEADLINE_MS = 1_000;

export interface ProcessRecord {
  /**
   * Bytes a thread of it wrote to its fd 1/2 (`thread-output-rpc.ts`), after what the process had
   * written; shown while `wanted`. Resolves once it is part of the process's output; rejects when
   * that has ended.
   */
  writeOutput?(
    stream: 'stdout' | 'stderr',
    bytes: Uint8Array,
    wanted: () => boolean,
  ): Promise<void>;
  /** The signals its listeners take, a `signalBit` mask. */
  caughtSignals?: number;
  /** A Worker's terminal size since its start, and the child it waits for, blocked on its ring. */
  terminalSize?: readonly [cols: number, rows: number];
  onResize?(cols: number, rows: number): void;
  readonly pid: number;
  readonly ppid: number;
  readonly treeParentPid: number;
  readonly published: boolean;
  readonly upstreamAuthority: boolean;
  physicalRoute?: SyncRpcCallerContext;
  readonly remoteOwnerPid?: number;
  readonly remoteOwnerRoute?: SyncRpcCallerContext;
  /** Its host starts it: a signal before that ends it here, no Worker started. */
  hosted?: boolean;
  /** While it listens: tells the owner of its ports that they are closed. */
  unlisten?: (() => void) | undefined;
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
  /** A Worker hosted for another realm, which has its handle (`hosted-worker.ts`). */
  route?: ProcessRoute;
  readonly abortController: AbortController;
  terminationRequested: boolean;
  /** `signal` ends it, before it ends anything the process started. */
  signalled?(signal: string): void;
  terminate(signal: string, afterDescendants?: Promise<void>): boolean;
  /** A Worker's: a SIGKILL after its accepted end ends a cut still waiting on a dead writer. */
  killPendingCut?(): boolean;
  /** Runs the process's listener for `signal`: false when it has none. */
  catchSignal?(signal: SignalName): boolean;
  /** Dead of a signal, its parent not told yet: in the table, `kill` answers (ADR-0749). */
  zombie?: Zombie;
  /** It died of this signal; it stays in the table until the descendants that go on are gone. */
  dyingOf?: SignalName;
  /** `dieAlone` ran: its parent hears of it now or later. */
  diedAlone?: boolean;
  /** Tells its parent of its death; its children live on (`SpawnOptions.childrenOutlive`). */
  dieAlone?(signal: SignalName): void;
  /** The program `exec` gave this one's place to: what is sent here is its (`SignalDelivery.one`). */
  replacedBy?: number;
  /** Blocked on a child, it has output of that to pass on: `SignalDelivery.relayedBy`. */
  relays?: boolean;
  /** Stops its program, wherever it runs. */
  announceDying?(signal: SignalName): void;
  fail(code: number): boolean;
  peerFail(error: Error): boolean;
}

export interface ProcessFederationLease {
  readonly pid: number;
  /** `hosted`: its Worker is the host's to start; the request for it may come later. */
  commit(hosted?: boolean): void;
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
  killRecordTree(record: ProcessRecord, signal: string): boolean;
  readonly signals: SignalDelivery;
  /** kill(2), answered by the root ledger. */
  signal(pid: number, signal: SignalName): SignalOutcome;
  /** The process reserved for a child of `creator`; `null`: its creator is ending. */
  hostedProcess(pid: number, creator: SyncRpcCallerContext): ProcessRecord | null;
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
}

/** How a Worker process ended, as its parent settles it. */
export type WorkerTerminalOutcome =
  | {
      readonly kind: 'exit';
      readonly code: number;
      readonly cause: 'natural' | 'failure';
      readonly error?: Error;
    }
  | { readonly kind: 'signal'; readonly signal: string }
  | { readonly kind: 'peererror'; readonly error: Error };

/** Why the descendants of an ended owner end. */
export function ownerEndedReason(pid: number, outcome: WorkerTerminalOutcome): Error {
  if (outcome.kind !== 'signal' && outcome.error !== undefined) return outcome.error;
  const how =
    outcome.kind === 'signal'
      ? 'terminated'
      : outcome.kind === 'exit' && outcome.cause === 'failure'
        ? 'failed'
        : 'exited';
  return new Error(`Worker owner PID ${String(pid)} ${how}`);
}
