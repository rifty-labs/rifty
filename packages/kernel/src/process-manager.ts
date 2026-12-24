/**
 * Minimal process manager: per-PID table, parent/child links, dispatch.
 *
 * `spawn` allocates a PID and runs a JS handler with an `IO` object;
 * `spawnWorker` spawns into its own Web Worker realm (ADR-0011).
 * `kill(pid, signal)` emits `exit`/`close`.
 * Per-PID records are swept from `table` after `exit` fires, and the internal
 * stdio/IPC emitters are stripped of listeners, so a long-lived host (the
 * playground) doesn't accumulate deceased records or per-spawn listener stacks.
 * The runtime-js `child_process` builtin wires Node's API surface to this
 * manager; tests exercise the manager directly.
 */

import { type SignalName, retireEventEmitterListeners } from '@riftydev/io';
import { EventEmitter } from './internal/event-emitter.ts';
import { getKernelHandlers } from './ipc/kernel-dispatcher.ts';
import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import { kernelWorker, kernelWorkerNotConfigured } from './kernel-worker.ts';
import { decodeIpcFrame, positivePid, rpcRecord } from './process-control-frame.ts';
import { endedReason } from './process-ended-reason.ts';
import {
  PROCESS_ABORT_RPC,
  PROCESS_COMMIT_RPC,
  PROCESS_LISTENING_RPC,
  PROCESS_PEER_DEATH_RPC,
  PROCESS_RESERVE_RPC,
  PROCESS_SETTLE_RPC,
  PROCESS_SIGNAL_RPC,
  PROCESS_SNAPSHOT_RPC,
  callRequiredUpstream,
  reserveProcessFederation,
} from './process-federation.ts';
import type {
  ProcessHandle,
  ProcessIO,
  ProcessListeningControl,
  ProcessSnapshot,
  SameRealmProcessHandle,
  WorkerProcessHandle,
} from './process-handle.ts';
import {
  type PhysicalStdio,
  type ProcessFederationLease,
  type ProcessRecord,
  type WorkerProcessTable,
  fenceWorker,
  throwCollectedErrors,
} from './process-record.ts';
import {
  FIRST_PID,
  type SignalOutcome,
  decodeSignal,
  deliverSignal,
  firstPidAt,
  pidAfter,
} from './process-signals.ts';
import { decodeProcessSnapshot, rpcString } from './process-snapshot.ts';
import { readKernelProcessSpec, readKernelSyncApi } from './shared-globals.ts';
import type { SpawnWorkerSpec } from './spawn-worker.ts';

export { DESCENDANT_SETTLEMENT_DEADLINE_MS } from './worker-process.ts';
export type {
  ProcessIO,
  ProcessHandleKind,
  ProcessHandle,
  ProcessListeningControl,
  SameRealmProcessHandle,
  WorkerProcessHandle,
  ProcessSnapshot,
} from './process-handle.ts';

interface ProcessRouteOwner {
  readonly ownerPid: number;
  readonly ownerRoute?: SyncRpcCallerContext;
}

interface ForwardedProcessRoute extends ProcessRouteOwner {
  readonly ppid: number;
  readonly settled: AbortController;
  killRequested: string | null;
}

export interface SpawnOptions {
  /** Working directory for the child. Defaults to the parent's cwd. */
  cwd?: string;
  threadIdentity?: { readonly pid: number; readonly ppid: number };
  federated?: boolean;
  replace?: boolean; // execve: the Worker takes the place and pid of `ppid`, a childless handler
  /** The host's own process, not a guest's: a guest's signal gets EPERM. */
  hostOwned?: boolean;
  /** A host-managed Worker uses the existing process federation authority. */
  remoteControl?: {
    readonly context: SyncRpcCallerContext;
    kill(pid: number, signal: string, cascade: boolean): boolean;
    signal(pid: number, signal: SignalName): boolean;
  };
}

/** Root cwd for processes that have no parent. */
export const DEFAULT_CWD = '/workspace';

const ROUTE_REMOTE_LISTENING = Symbol('ProcessManager.routeRemoteListening');
const ROUTE_REMOTE_PEER_DEATH = Symbol('ProcessManager.routeRemotePeerDeath');
const ROUTES_UPSTREAM = Symbol('ProcessManager.routesUpstream');
const HAS_LOCAL_AUTHORITY = Symbol('ProcessManager.hasLocalAuthority');
const VALIDATE_RESERVE_PARENT = Symbol('ProcessManager.validateReserveParent');
const VALIDATE_FORWARDED = Symbol('ProcessManager.validateForwarded');

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) =>
    signal.addEventListener('abort', () => resolve(), { once: true }),
  );
}

export class ProcessManager {
  private nextPid = FIRST_PID; // PID 1 is reserved for the main worker.
  private readonly table: Map<number, ProcessRecord> = new Map();
  /**
   * PIDs whose terminal callbacks are still running. Authority is already gone
   * (the record left `table`), but `'exit'`/`'close'` listeners have not run
   * yet — and a listener that spawns would attach a child to a subtree the
   * kill already swept, so nothing would ever reap it. Cleared once the
   * process finishes settling.
   */
  private readonly settlingPids = new Set<number>();
  private readonly hiddenThreads = new Set<ProcessRecord>();
  private readonly pendingRemote = new Map<
    number,
    {
      readonly command: string;
      readonly ppid: number;
      readonly cwd: string;
      readonly upstreamAuthority: boolean;
    } & ProcessRouteOwner
  >();
  private readonly forwardedRoutes = new Map<number, ForwardedProcessRoute>();
  private readonly physicalRoutes = new WeakMap<SyncRpcCallerContext, ProcessRecord>();
  /** One-way: an ancestor kill ends this realm, so its Workers are released (ADR-0548). */
  private realmEnding = false;
  /** What a Worker process asks of this manager (`worker-process.ts`). */
  private readonly workerTable: WorkerProcessTable = {
    admit: (record) => this.admit(record),
    isLive: (record) => this.isLive(record),
    callerRecord: (caller) => this.physicalRoutes.get(caller),
    realmEnding: () => this.realmEnding,
    killRecordTree: (record, signal) => this.killRecordTree(record, signal),
    signalRecord: (record, signal) => this.signalRecord(record, signal),
    failRecord: (record, code) => this.failRecord(record, code),
    terminateDescendants: (pid, signal) => this.terminateDescendants(pid, signal),
    retireOwnerDescendants: (record, error) => this.retireOwnerDescendants(record, error),
    retire: (record, emitters) => this.retire(record, emitters),
    finalize: (record, handle, emitters) => this.finalize(record, handle, emitters),
    finishSettlement: (record, errors, publish) => this.finishSettlement(record, errors, publish),
    startWorker: (command, spec, ppid, options, inherited) =>
      this.startWorker(command, spec, ppid, options, inherited),
  };

  spawn(
    command: string,
    handler: (io: ProcessIO) => unknown | Promise<unknown>,
    ppid = 1,
    options: SpawnOptions = {},
  ): ProcessHandle {
    this.assertAdmitsChild(ppid);
    const { cwd: initialCwd, federation, pid } = this.identify(command, ppid, options);
    const parentToChild = new EventEmitter();
    const childToParent = new EventEmitter();
    const abortController = new AbortController();

    const record: ProcessRecord = {
      pid,
      ppid,
      treeParentPid: ppid,
      published: true,
      upstreamAuthority: federation !== null,
      ...(options.remoteControl === undefined
        ? {}
        : { physicalRoute: options.remoteControl.context }),
      remoteListening: false,
      command,
      hostOwned: options.hostOwned === true,
      cwd: initialCwd,
      exitCode: null,
      signalCode: null,
      parentToChild,
      handle: null,
      abortController,
      terminationRequested: false,
      terminate: () => false,
      fail: () => false,
      peerFail: () => false,
    };
    const manager = this;

    class Handle extends EventEmitter implements SameRealmProcessHandle {
      readonly kind = 'same-realm' as const;
      readonly pid = pid;
      readonly ppid = ppid;
      readonly command = command;
      exitCode: number | null = null;
      signalCode: string | null = null;
      readonly ports = undefined;

      get cwd(): string {
        return record.cwd;
      }
      setCwd(next: string): void {
        record.cwd = next;
      }
      send(message: unknown): boolean {
        parentToChild.emit('message', message);
        return true;
      }
      kill(signal = 'SIGTERM'): boolean {
        return manager.killRecordTree(record, signal);
      }
      signal(signal: SignalName): boolean {
        return manager.signalRecord(record, signal);
      }
      readonly controlKill = options.remoteControl?.kill.bind(options.remoteControl);
      readonly controlSignal = options.remoteControl?.signal.bind(options.remoteControl);
    }

    const handle = new Handle();
    const settle = (code: number | null, signal: string | null): boolean => {
      if (!manager.isLive(record)) return false;
      record.terminationRequested = true;
      const errors: unknown[] = [];
      const outcomePublished = handle.exitCode !== null || handle.signalCode !== null;
      const exitCode = outcomePublished ? handle.exitCode : code;
      const signalCode = outcomePublished ? handle.signalCode : signal;
      try {
        manager.terminateDescendants(pid, signalCode ?? 'SIGTERM', undefined, true);
      } catch (error) {
        errors.push(error);
      }
      try {
        abortController.abort(endedReason());
      } catch (error) {
        errors.push(error);
      }
      if (!outcomePublished) {
        handle.exitCode = exitCode;
        handle.signalCode = signalCode;
        try {
          handle.emit('exit', exitCode, signalCode);
        } catch (error) {
          errors.push(error);
        }
        try {
          handle.emit('close', exitCode, signalCode);
        } catch (error) {
          errors.push(error);
        }
      }
      try {
        manager.finalize(record, handle, [parentToChild, childToParent]);
      } catch (error) {
        errors.push(error);
      }
      manager.finishSettlement(
        record,
        errors,
        federation === null
          ? undefined
          : options.remoteControl === undefined
            ? () => federation.settle(exitCode, signalCode)
            : // Its realm is gone, with the descendants only that realm would report.
              () => federation.peerDeath(endedReason()),
      );
      return true;
    };
    record.terminate = (signal) =>
      handle.exitCode === null && handle.signalCode === null && settle(null, signal);
    record.fail = (code) =>
      handle.exitCode === null && handle.signalCode === null && settle(code, null);
    record.peerFail = (error) => {
      if (!manager.isLive(record)) return false;
      record.terminationRequested = true;
      const errors: unknown[] = [];
      try {
        manager.retireOwnerDescendants(record, error);
      } catch (failure) {
        errors.push(failure);
      }
      try {
        abortController.abort(endedReason());
      } catch (failure) {
        errors.push(failure);
      }
      try {
        handle.emit('peererror', error);
      } catch (failure) {
        errors.push(failure);
      }
      try {
        handle.emit('close', null, null);
      } catch (failure) {
        errors.push(failure);
      }
      try {
        manager.finalize(record, handle, [parentToChild, childToParent]);
      } catch (failure) {
        errors.push(failure);
      }
      throwCollectedErrors(`Process PID ${String(pid)} peer retirement failed`, errors);
      return true;
    };
    childToParent.on('message', (msg) => handle.emit('message', msg));
    childToParent.on('stdout', (chunk) => handle.emit('stdout', chunk));
    childToParent.on('stderr', (chunk) => handle.emit('stderr', chunk));

    record.handle = handle;
    this.admit(record);
    try {
      federation?.commit();
    } catch (error) {
      record.terminate('SIGTERM');
      federation?.abort();
      throw error;
    }

    const io: ProcessIO = {
      complete: (code) => settle(code, null),
      write(stream, chunk) {
        childToParent.emit(stream, chunk);
      },
      send(message) {
        childToParent.emit('message', message);
      },
      onMessage(h) {
        parentToChild.on('message', h);
        return () => parentToChild.off('message', h);
      },
      onSignal(catchSignal) {
        if (manager.isLive(record)) record.catchSignal = catchSignal;
      },
      signal: abortController.signal,
    };

    queueMicrotask(async () => {
      let exitCode = 0;
      const errors: unknown[] = [];
      try {
        await handler(io);
      } catch (err) {
        exitCode = 1;
        try {
          childToParent.emit(
            'stderr',
            err instanceof Error ? `${err.stack ?? err.message}\n` : String(err),
          );
        } catch (error) {
          errors.push(error);
        }
      }
      if (manager.isLive(record)) {
        try {
          if (handle.exitCode !== null || handle.signalCode !== null) {
            settle(handle.exitCode, handle.signalCode);
          } else {
            settle(exitCode, null);
          }
        } catch (error) {
          errors.push(error);
        }
      }
      throwCollectedErrors(`Process PID ${String(pid)} handler settlement failed`, errors);
    });

    return handle;
  }

  private admit(record: ProcessRecord): void {
    if (record.published) this.table.set(record.pid, record);
    else this.hiddenThreads.add(record);
    if (record.physicalRoute !== undefined) this.physicalRoutes.set(record.physicalRoute, record);
  }

  /**
   * Drop the per-PID record and the listeners on `emitters` + `handle`, on a kill and on a natural
   * exit. The handle survives: callers read its `exitCode`. Idempotent.
   */
  private finalize(
    record: ProcessRecord,
    handle: ProcessHandle | null,
    emitters: EventEmitter[],
  ): void {
    if (!this.retire(record, emitters)) return;
    if (handle) retireEventEmitterListeners(handle);
  }

  /** Retire process authority now while preserving handle listeners until close. */
  private retire(record: ProcessRecord, emitters: EventEmitter[]): boolean {
    if (!this.isLive(record)) return false;
    record.catchSignal = undefined; // It holds the program; a parent's handle holds the record.
    const errors: unknown[] = [];
    if (record.physicalRoute !== undefined) {
      try {
        this.retirePhysicalRoutes(record);
      } catch (error) {
        errors.push(error);
      }
    }
    if (record.published) {
      this.table.delete(record.pid);
      this.settlingPids.add(record.pid);
      // Children still starting: the realm that would commit or abort them may be gone.
      for (const [pid, { ppid }] of this.pendingRemote) {
        if (ppid === record.pid) this.pendingRemote.delete(pid);
      }
    } else this.hiddenThreads.delete(record);
    if (record.physicalRoute !== undefined) this.physicalRoutes.delete(record.physicalRoute);
    for (const e of emitters) retireEventEmitterListeners(e);
    throwCollectedErrors(`Worker owner PID ${String(record.pid)} route retirement failed`, errors);
    return true;
  }

  /** Keep the PID fenced through close callbacks. Publish to ancestors after their final jobs. */
  private finishSettlement(record: ProcessRecord, errors: unknown[], publish?: () => void): void {
    const finish = (): void => {
      try {
        publish?.();
      } catch (error) {
        errors.push(error);
      }
      this.settlingPids.delete(record.pid);
      const kind = record.handle?.kind === 'worker' ? 'Worker' : 'Process';
      throwCollectedErrors(`${kind} PID ${String(record.pid)} terminal settlement failed`, errors);
    };
    if (publish) queueMicrotask(finish);
    else finish();
  }

  /**
   * Admission fence for a new child. A parent that is terminating — or that
   * is running its terminal callbacks — cannot gain descendants.
   */
  private assertAdmitsChild(ppid: number): void {
    const parent = this.table.get(ppid);
    if (parent?.terminationRequested === true || this.settlingPids.has(ppid)) {
      throw new Error(`spawn: PID ${String(ppid)} is terminating and cannot admit a new child`);
    }
  }

  /** Spawn into its own Worker realm (ADR-0011). See `spawnWithWorkerInput`. */
  spawnWorker(
    command: string,
    spec: SpawnWorkerSpec,
    ppid = 1,
    options: SpawnOptions = {},
  ): ProcessHandle {
    return this.startWorker(command, spec, ppid, options);
  }

  /** One child on the blocked caller's physical descriptors (`startInheritedWorker`). */
  async spawnInheritedWorker(
    caller: SyncRpcCallerContext,
    command: string,
    prepare: (entry: SpawnWorkerSpec['entry']) => Promise<SpawnWorkerSpec>,
  ): Promise<Pick<WorkerProcessHandle, 'pid' | 'kill' | 'on' | 'off' | 'once'>> {
    return this.workers().startInherited(this.workerTable, caller, command, prepare);
  }

  private workers(): NonNullable<typeof kernelWorker.processes> {
    if (kernelWorker.processes === null) throw kernelWorkerNotConfigured();
    return kernelWorker.processes;
  }

  private startWorker(
    command: string,
    spec: SpawnWorkerSpec,
    parent: number,
    options: SpawnOptions,
    inherited?: PhysicalStdio,
  ): WorkerProcessHandle {
    const thread = options.threadIdentity;
    if (thread === undefined) this.assertAdmitsChild(parent);
    const workers = this.workers();
    const replaced = options.replace ? this.table.get(parent) : undefined;
    const ppid = replaced?.ppid ?? parent;
    if (replaced) this.table.delete(parent);
    const { cwd, federation, pid } = this.identify(command, ppid, options, spec.cwd);
    return workers.start(this.workerTable, {
      command,
      spec: { ...spec, cwd },
      pid: replaced?.pid ?? pid,
      ppid: thread?.ppid ?? ppid,
      treeParentPid: ppid,
      published: thread === undefined,
      hostOwned: options.hostOwned === true,
      federation,
      ...(inherited === undefined ? {} : { inherited }),
    });
  }

  /**
   * A child's identity, the same in every tier: its cwd (ADR-0019: a snapshot of its parent's. A
   * `ppid` that already exited is gone from `table` and gives `DEFAULT_CWD`), lease and pid.
   */
  private identify(
    command: string,
    ppid: number,
    options: SpawnOptions,
    specCwd?: string,
  ): { cwd: string; federation: ProcessFederationLease | null; pid: number } {
    const cwd = options.cwd ?? specCwd ?? this.table.get(ppid)?.cwd ?? DEFAULT_CWD;
    const federation = reserveProcessFederation(options.federated === true, command, ppid, cwd);
    const pid = options.threadIdentity?.pid ?? federation?.pid ?? this.allocateLocalPid();
    return { cwd, federation, pid };
  }

  get(pid: number): ProcessHandle | null {
    return this.table.get(pid)?.handle ?? null;
  }

  list(): ProcessHandle[] {
    return [...this.table.values()].flatMap(({ handle }) => handle ?? []);
  }

  snapshot(): ProcessSnapshot[] {
    return [
      { pid: 1, ppid: 0, command: 'rifty' },
      ...[...this.table.values()].flatMap(({ published, pid, ppid, command }) =>
        published ? [{ pid, ppid, command }] : [],
      ),
    ];
  }

  /** `realmEnding`: the caller's ancestor kill also ends this realm (ADR-0548). */
  kill(pid: number, signal = 'SIGTERM', realmEnding = false): boolean {
    if (realmEnding) this.realmEnding = true;
    const record = this.table.get(pid); // ADR-0347: manager confirms settlement; handles admit once.
    // TODO(backlog: kernel/sigkill-escalation-after-accepted-outcome): escalation stops the
    // writer after the descendant barrier but preserves the accepted end.
    if (record) return this.killRecordTree(record, signal) || record.terminationRequested;
    const route = this.forwardedRoutes.get(pid);
    if (route === undefined) return false;
    if (route.killRequested && (signal !== 'SIGKILL' || route.killRequested === signal))
      return true;
    const owner = this.physicalOwnerHandle(route.ownerPid, route.ownerRoute);
    if (!owner?.controlKill?.(pid, signal, this.hostEnds(route.ownerPid, route.ownerRoute))) {
      return route.killRequested !== null;
    }
    route.killRequested = signal;
    return true;
  }

  /**
   * kill(2) from any realm: the root ledger answers. A listener runs in its process's own time;
   * the reply says only that the signal was sent.
   */
  signal(pid: number, signal: SignalName | null): SignalOutcome {
    const record = this.table.get(pid);
    const { exitCode = null, signalCode = null } = record?.handle ?? {};
    // Its `'exit'` event is running, the root may not know yet: Node has reaped it.
    if ((exitCode ?? signalCode) !== null || this.settlingPids.has(pid)) return 'ESRCH';
    const upstream = readKernelSyncApi();
    if (upstream !== null && !this[HAS_LOCAL_AUTHORITY]()) {
      return upstream.call(PROCESS_SIGNAL_RPC, { pid, signal }) as SignalOutcome;
    }
    if (pid === 1) return signal === null ? 'ok' : 'EPERM';
    if (record === undefined) return this.pendingRemote.has(pid) ? 'ok' : 'ESRCH';
    if (record.hostOwned) return 'EPERM';
    if (signal !== null) this.signalRecord(record, signal);
    return 'ok';
  }

  /** The root's signal for a process this realm hosts, or a descendant's realm does. */
  signalHosted(pid: number, signal: SignalName): void {
    const record = this.table.get(pid);
    const route = this.forwardedRoutes.get(pid);
    if (record !== undefined) this.signalRecord(record, signal);
    else if (route !== undefined) {
      this.physicalOwnerHandle(route.ownerPid, route.ownerRoute)?.controlSignal?.(pid, signal);
    } else {
      // A no-COI realm's children report to the root past it: the process, if it lives, is below.
      for (const { handle } of this.table.values()) handle?.controlSignal?.(pid, signal);
    }
  }

  private signalRecord(record: ProcessRecord, signal: SignalName): boolean {
    if (!this.isLive(record)) return false;
    // Ending already, as a process not reaped yet: the signal is sent, nothing is left to run it.
    if (record.terminationRequested && signal !== 'SIGKILL') return true;
    if (record.remoteOwnerPid === undefined) {
      deliverSignal(record, signal, (end) => this.killRecordTree(record, end));
      return true;
    }
    // The physical owner knows the listeners: it decides.
    const owner = this.physicalOwnerHandle(record.remoteOwnerPid, record.remoteOwnerRoute);
    return owner?.controlSignal?.(record.pid, signal) ?? false;
  }

  /** The root ledger of a stored project: pids do not repeat those of its earlier sessions. */
  startPidsAt(now: number): void {
    this.nextPid = firstPidAt(now);
  }

  private allocateLocalPid(): number {
    let pid = this.nextPid;
    while (this.table.has(pid) || this.pendingRemote.has(pid) || this.forwardedRoutes.has(pid)) {
      pid = pidAfter(pid);
    }
    this.nextPid = pidAfter(pid);
    return pid;
  }

  reserveRemoteProcess(
    command: string,
    ppid: number,
    cwd: string,
    ownerPid: number,
    ownerRoute?: SyncRpcCallerContext,
  ): number {
    if (!this.ownsProcess(ownerPid, ppid)) {
      throw new Error(`process.reserve: ppid ${ppid} is outside caller ${ownerPid}'s subtree`);
    }
    const pid = this.allocateLocalPid();
    this.pendingRemote.set(pid, {
      command,
      ppid,
      cwd,
      ownerPid,
      ...(ownerRoute === undefined ? {} : { ownerRoute }),
      upstreamAuthority: false,
    });
    return pid;
  }

  reserveForwardedProcess(
    pid: number,
    command: string,
    ppid: number,
    cwd: string,
    ownerPid: number,
    ownerRoute?: SyncRpcCallerContext,
  ): void {
    if (this.table.has(pid) || this.pendingRemote.has(pid) || this.forwardedRoutes.has(pid)) {
      throw new Error(`process.reserve: forwarded PID ${pid} is already known`);
    }
    if (!this.ownsProcess(ownerPid, ppid)) {
      throw new Error(`process.reserve: ppid ${ppid} is outside caller ${ownerPid}'s subtree`);
    }
    this.pendingRemote.set(pid, {
      command,
      ppid,
      cwd,
      ownerPid,
      ...(ownerRoute === undefined ? {} : { ownerRoute }),
      upstreamAuthority: true,
    });
  }

  commitRemoteProcess(pid: number, ownerPid: number, ownerRoute?: SyncRpcCallerContext): void {
    const pending = this.pendingRemote.get(pid);
    if (pending === undefined || !this.sameRoute(pending, ownerPid, ownerRoute)) {
      throw new Error(`process.commit: PID ${pid} has no matching reservation`);
    }
    if (!this.ownsProcess(ownerPid, pending.ppid)) {
      this.pendingRemote.delete(pid);
      throw new Error(`process.commit: parent ${pending.ppid} is no longer owned by ${ownerPid}`);
    }
    this.pendingRemote.delete(pid);
    const { command, cwd, ppid, upstreamAuthority } = pending;
    if (upstreamAuthority) {
      this.forwardedRoutes.set(pid, {
        ppid,
        ownerPid,
        ...(ownerRoute === undefined ? {} : { ownerRoute }),
        settled: new AbortController(),
        killRequested: null,
      });
      return;
    }
    const record: ProcessRecord = {
      pid,
      ppid,
      treeParentPid: ppid,
      published: true,
      upstreamAuthority,
      remoteOwnerPid: ownerPid,
      ...(ownerRoute === undefined ? {} : { remoteOwnerRoute: ownerRoute }),
      remoteListening: false,
      command,
      hostOwned: false,
      cwd,
      exitCode: null,
      signalCode: null,
      parentToChild: new EventEmitter(),
      handle: null,
      abortController: new AbortController(),
      terminationRequested: false,
      terminate: () => false,
      fail: () => false,
      peerFail: () => false,
    };
    let killRequested: string | null = null;
    record.terminate = (signal) => {
      if (
        !this.isLive(record) ||
        (killRequested && (signal !== 'SIGKILL' || killRequested === signal))
      )
        return false;
      const route = this.physicalOwnerHandle(ownerPid, ownerRoute);
      if (!route?.controlKill?.(pid, signal, this.hostEnds(ownerPid, ownerRoute))) return false;
      record.terminationRequested = true;
      killRequested = signal;
      return true;
    };
    record.killPendingCut = () => record.terminate('SIGKILL');
    record.fail = () => false;
    record.peerFail = (error) => {
      if (!this.isLive(record)) return false;
      record.terminationRequested = true;
      const errors: unknown[] = [];
      try {
        this.retireOwnerDescendants(record, error);
      } catch (failure) {
        errors.push(failure);
      }
      try {
        record.abortController.abort(error);
      } catch (failure) {
        errors.push(failure);
      }
      try {
        this.finalize(record, null, [record.parentToChild]);
      } catch (failure) {
        errors.push(failure);
      }
      throwCollectedErrors(`Remote process PID ${String(pid)} peer retirement failed`, errors);
      return true;
    };
    this.table.set(pid, record);
  }

  abortRemoteProcess(pid: number, ownerPid: number, ownerRoute?: SyncRpcCallerContext): void {
    const pending = this.pendingRemote.get(pid);
    if (this.sameRoute(pending, ownerPid, ownerRoute)) this.pendingRemote.delete(pid);
  }

  hasPendingRemoteProcess(pid: number): boolean {
    return this.pendingRemote.has(pid);
  }

  [ROUTES_UPSTREAM](pid: number): boolean {
    return (
      this.pendingRemote.get(pid)?.upstreamAuthority ??
      (this.forwardedRoutes.has(pid) ? true : undefined) ??
      this.table.get(pid)?.upstreamAuthority ??
      (readKernelProcessSpec()?.pid === pid ? true : undefined) ??
      false
    );
  }

  [HAS_LOCAL_AUTHORITY](): boolean {
    return [...this.table.values()].some((record) => record.published && !record.upstreamAuthority);
  }

  [VALIDATE_RESERVE_PARENT](ppid: number, ownerPid: number): void {
    if (!this.ownsProcess(ownerPid, ppid)) {
      throw new Error(`process.reserve: ppid ${ppid} is outside caller ${ownerPid}'s subtree`);
    }
  }

  [VALIDATE_FORWARDED](
    pid: number,
    ownerPid: number,
    ownerRoute: SyncRpcCallerContext | undefined,
    state: 'reserved' | 'committed',
    method: string,
  ): void {
    const route =
      state === 'reserved' ? this.pendingRemote.get(pid) : this.forwardedRoutes.get(pid);
    if (!this.sameRoute(route, ownerPid, ownerRoute)) {
      throw new Error(`${method}: PID ${pid} has no matching ${state} route`);
    }
  }

  [ROUTE_REMOTE_LISTENING](
    pid: number,
    ownerPid: number,
    ownerRoute: SyncRpcCallerContext | undefined,
    control: ProcessListeningControl,
  ): void {
    const record = this.table.get(pid);
    const forwarded = this.forwardedRoutes.get(pid);
    const owned = this.sameRoute(forwarded, ownerPid, ownerRoute);
    if (!owned && !this.sameRoute(record, ownerPid, ownerRoute, true)) {
      throw new Error(`process.listening: PID ${pid} has no matching remote owner`);
    }
    if (owned) return;
    const route = this.physicalOwnerHandle(ownerPid, ownerRoute);
    if (route?.controlKill === undefined) {
      throw new Error(`process.listening: owner PID ${ownerPid} has no live worker route`);
    }
    route.emit('control:listening', { ...control, pid });
    if (record !== undefined) record.remoteListening = control.ports.length > 0;
  }

  [ROUTE_REMOTE_PEER_DEATH](
    pid: number,
    ownerPid: number,
    ownerRoute: SyncRpcCallerContext | undefined,
    error: Error,
  ): void {
    const record = this.table.get(pid);
    const forwarded = this.forwardedRoutes.get(pid);
    const forwardedOwned = this.sameRoute(forwarded, ownerPid, ownerRoute);
    if (!forwardedOwned && !this.sameRoute(record, ownerPid, ownerRoute, true)) {
      throw new Error(`process.peer-death: PID ${pid} has no matching remote owner`);
    }
    if (forwardedOwned) {
      this.deleteForwardedSubtree(pid);
      return;
    }
    const owner = this.physicalOwnerHandle(ownerPid, ownerRoute);
    if (owner?.controlKill === undefined) {
      throw new Error(`process.peer-death: owner PID ${ownerPid} has no live worker route`);
    }
    const errors: unknown[] = [];
    if (record?.remoteListening) {
      try {
        owner.emit('control:listening', { pid, ports: [] } satisfies ProcessListeningControl);
      } catch (failure) {
        errors.push(failure);
      } finally {
        record.remoteListening = false;
      }
    }
    try {
      record?.peerFail(error);
    } catch (failure) {
      errors.push(failure);
    }
    throwCollectedErrors(`Remote process PID ${String(pid)} peer-death failed`, errors);
  }

  settleRemoteProcess(
    pid: number,
    ownerPid: number,
    code: number | null,
    signal: string | null,
    ownerRoute?: SyncRpcCallerContext,
  ): void {
    const record = this.table.get(pid);
    if (record === undefined) {
      const forwarded = this.forwardedRoutes.get(pid);
      if (this.sameRoute(forwarded, ownerPid, ownerRoute)) {
        forwarded?.settled.abort();
        this.forwardedRoutes.delete(pid);
      }
      return;
    }
    if (!this.sameRoute(record, ownerPid, ownerRoute, true)) return;
    const errors: unknown[] = [];
    if (record.remoteListening) {
      const owner = this.physicalOwnerHandle(ownerPid, ownerRoute);
      if (owner?.controlKill === undefined) {
        errors.push(new Error(`process.settle: owner PID ${ownerPid} has no live worker route`));
      } else {
        try {
          owner.emit('control:listening', { pid, ports: [] } satisfies ProcessListeningControl);
        } catch (error) {
          errors.push(error);
        }
      }
      record.remoteListening = false;
    }
    record.exitCode = code;
    record.signalCode = signal;
    record.terminationRequested = true;
    try {
      record.abortController.abort();
    } catch (error) {
      errors.push(error);
    }
    try {
      this.finalize(record, null, [record.parentToChild]);
    } catch (error) {
      errors.push(error);
    }
    throwCollectedErrors(`Remote process PID ${String(pid)} settlement failed`, errors);
  }

  spawnWorkerThread(
    spec: SpawnWorkerSpec,
    identity: { readonly pid: number; readonly ppid: number },
    options: SpawnOptions = {},
  ): ProcessHandle {
    return this.spawnWorker('worker_threads', spec, identity.pid, {
      ...options,
      threadIdentity: identity,
    });
  }

  private killRecordTree(record: ProcessRecord, signal: string): boolean {
    if (!this.isLive(record)) return false;
    if (record.terminationRequested) {
      if (signal !== 'SIGKILL') return false;
      const escalated = record.stdio?.child?.kill(signal) ?? false;
      return (record.killPendingCut?.() ?? false) || escalated;
    }
    fenceWorker(record);
    const errors: unknown[] = [];
    try {
      this.cancelPhysicalPendingReservations(record);
    } catch (error) {
      errors.push(error);
    }
    try {
      if (record.published) this.terminateDescendants(record.pid, signal);
      else this.terminatePhysicalRemoteRecords(record, signal);
    } catch (error) {
      errors.push(error);
    }
    try {
      this.terminatePhysicalForwardedRoutes(record, signal);
    } catch (error) {
      errors.push(error);
    }
    const descendantSettlement =
      signal !== 'SIGKILL' && record.handle?.kind === 'worker'
        ? this.waitForPhysicalRemoteDescendants(record)
        : undefined;
    let accepted = false;
    try {
      accepted = record.terminate(signal, descendantSettlement);
    } catch (error) {
      errors.push(error);
    }
    if (!accepted && this.isLive(record)) record.terminationRequested = false;
    throwCollectedErrors(`Worker PID ${String(record.pid)} termination admission failed`, errors);
    return accepted;
  }

  private terminateDescendants(
    pid: number,
    signal: string,
    visited = new Set<ProcessRecord>(),
    retireLocal = false,
  ): void {
    const directChildren = [...this.table.values(), ...this.hiddenThreads].filter(
      (record) => record.treeParentPid === pid && !visited.has(record),
    );
    const errors: unknown[] = [];
    for (const child of directChildren) {
      visited.add(child);
      try {
        this.terminateDescendants(child.pid, signal, visited, retireLocal);
      } catch (error) {
        errors.push(error);
      }
      if (!this.isLive(child)) continue;
      if (child.remoteOwnerPid === undefined) {
        try {
          this.cancelPhysicalPendingReservations(child);
        } catch (error) {
          errors.push(error);
        }
        try {
          this.terminatePhysicalForwardedRoutes(child, signal);
        } catch (error) {
          errors.push(error);
        }
      }
      try {
        if (!child.terminationRequested) {
          const afterDescendants =
            signal !== 'SIGKILL' && child.handle?.kind === 'worker'
              ? this.waitForPhysicalRemoteDescendants(child)
              : undefined;
          child.terminate(signal, afterDescendants);
        } else if (signal === 'SIGKILL') child.killPendingCut?.();
        if (retireLocal && child.remoteOwnerPid === undefined) child.killPendingCut?.();
      } catch (error) {
        errors.push(error);
      }
    }
    throwCollectedErrors(`Process PID ${String(pid)} descendant termination failed`, errors);
  }

  private terminatePhysicalRemoteRecords(owner: ProcessRecord, signal: string): void {
    const records = [...this.table.values()].filter(
      (record) =>
        record.remoteOwnerPid !== undefined &&
        this.isPhysicalOwner(owner, record.remoteOwnerPid, record.remoteOwnerRoute),
    );
    const owned = new Set(records);
    const depth = (record: ProcessRecord): number => {
      let current = record;
      let value = 0;
      const seen = new Set<ProcessRecord>();
      while (!seen.has(current)) {
        seen.add(current);
        const parent = records.find((candidate) => candidate.pid === current.ppid);
        if (parent === undefined || !owned.has(parent)) return value;
        current = parent;
        value++;
      }
      return value;
    };
    records.sort((left, right) => depth(right) - depth(left));
    const errors: unknown[] = [];
    for (const record of records) {
      if (!this.isLive(record)) continue;
      try {
        if (!record.terminationRequested) record.terminate(signal);
        else if (signal === 'SIGKILL') record.killPendingCut?.();
      } catch (error) {
        errors.push(error);
      }
    }
    throwCollectedErrors(
      `Worker PID ${String(owner.pid)} remote descendant termination failed`,
      errors,
    );
  }

  private cancelPhysicalPendingReservations(owner: ProcessRecord): void {
    const errors: unknown[] = [];
    for (const [pid, pending] of [...this.pendingRemote]) {
      if (!this.isPhysicalOwner(owner, pending.ownerPid, pending.ownerRoute)) continue;
      try {
        if (pending.upstreamAuthority) callRequiredUpstream(PROCESS_ABORT_RPC, { pid });
      } catch (error) {
        errors.push(error);
      } finally {
        this.pendingRemote.delete(pid);
      }
    }
    throwCollectedErrors(
      `Worker PID ${String(owner.pid)} pending reservation cancellation failed`,
      errors,
    );
  }

  private terminatePhysicalForwardedRoutes(owner: ProcessRecord, signal: string): void {
    const routes = [...this.forwardedRoutes].filter(([, route]) =>
      this.isPhysicalOwner(owner, route.ownerPid, route.ownerRoute),
    );
    const pids = new Set(routes.map(([pid]) => pid));
    const depth = (pid: number, route: ForwardedProcessRoute): number => {
      let parentPid = route.ppid;
      let value = 0;
      const seen = new Set<number>([pid]);
      while (pids.has(parentPid) && !seen.has(parentPid)) {
        seen.add(parentPid);
        value++;
        const parent = this.forwardedRoutes.get(parentPid);
        if (parent === undefined) break;
        parentPid = parent.ppid;
      }
      return value;
    };
    routes.sort(
      ([leftPid, left], [rightPid, right]) => depth(rightPid, right) - depth(leftPid, left),
    );
    const errors: unknown[] = [];
    for (const [pid, route] of routes) {
      if (route.killRequested && signal !== 'SIGKILL') continue;
      try {
        this.kill(pid, signal);
      } catch (error) {
        errors.push(error);
      }
    }
    throwCollectedErrors(
      `Worker PID ${String(owner.pid)} forwarded descendant termination failed`,
      errors,
    );
  }

  private waitForPhysicalRemoteDescendants(owner: ProcessRecord): Promise<void> | undefined {
    const barriers = [
      ...[...this.table.values()]
        .filter(
          (record) =>
            record.terminationRequested &&
            record.remoteOwnerPid !== undefined &&
            this.isPhysicalOwner(owner, record.remoteOwnerPid, record.remoteOwnerRoute),
        )
        .map(({ abortController }) => waitForAbort(abortController.signal)),
      ...[...this.forwardedRoutes.values()]
        .filter(
          (route) =>
            route.killRequested && this.isPhysicalOwner(owner, route.ownerPid, route.ownerRoute),
        )
        .map(({ settled }) => waitForAbort(settled.signal)),
    ];
    return barriers.length ? Promise.all(barriers).then(() => undefined) : undefined;
  }

  private failRecord(record: ProcessRecord, code: number): boolean {
    return this.isLive(record) && record.fail(code);
  }
  private peerFailRecord(record: ProcessRecord, error: Error): boolean {
    return this.isLive(record) && record.peerFail(error);
  }
  private retireOwnerDescendants(record: ProcessRecord, error: Error): void {
    if (record.published) this.retirePeerDescendants(record.pid, error, new Set([record]));
  }
  private retirePeerDescendants(
    pid: number,
    error: Error,
    visited = new Set<ProcessRecord>(),
  ): void {
    const directChildren = [...this.table.values(), ...this.hiddenThreads].filter(
      (record) => record.treeParentPid === pid && !visited.has(record),
    );
    const errors: unknown[] = [];
    for (const child of directChildren) {
      visited.add(child);
      try {
        this.retirePeerDescendants(child.pid, error, visited);
      } catch (failure) {
        errors.push(failure);
      }
      if (!this.isLive(child)) continue;
      try {
        if (child.remoteOwnerPid !== undefined) child.peerFail(error);
        else {
          if (!child.terminationRequested) child.terminate('SIGTERM');
          // The owner is gone. Even a first cut can have a stranded writer.
          child.killPendingCut?.();
        }
      } catch (failure) {
        errors.push(failure);
      }
    }
    throwCollectedErrors(`Process PID ${String(pid)} peer descendant retirement failed`, errors);
  }

  private isLive(record: ProcessRecord): boolean {
    return record.published
      ? this.table.get(record.pid) === record
      : this.hiddenThreads.has(record);
  }

  private ownsProcess(ownerPid: number, candidatePid: number): boolean {
    let cursor = candidatePid;
    const seen = new Set<number>();
    while (!seen.has(cursor)) {
      const record = this.table.get(cursor);
      const forwarded = this.forwardedRoutes.get(cursor);
      if (record?.terminationRequested === true || forwarded?.killRequested) return false;
      if (cursor === ownerPid) return true;
      seen.add(cursor);
      const parentPid = record?.ppid ?? forwarded?.ppid;
      if (parentPid === undefined) return false;
      cursor = parentPid;
    }
    return false;
  }

  /** Whether the realm hosting a route ends with an admitted kill of it or an ancestor. */
  private hostEnds(ownerPid: number, ownerRoute?: SyncRpcCallerContext): boolean {
    let record =
      ownerRoute === undefined ? this.table.get(ownerPid) : this.physicalRoutes.get(ownerRoute);
    const seen = new Set<ProcessRecord>();
    while (record !== undefined && !seen.has(record)) {
      if (record.terminationRequested) return true;
      seen.add(record);
      record = this.table.get(record.treeParentPid);
    }
    return this.realmEnding;
  }

  private physicalOwnerHandle(
    ownerPid: number,
    ownerRoute?: SyncRpcCallerContext,
  ): ProcessHandle | undefined {
    return (
      (ownerRoute === undefined ? this.table.get(ownerPid) : this.physicalRoutes.get(ownerRoute))
        ?.handle ?? undefined
    );
  }

  private isPhysicalOwner(
    record: ProcessRecord,
    ownerPid: number,
    ownerRoute?: SyncRpcCallerContext,
  ): boolean {
    return ownerRoute === undefined ? record.pid === ownerPid : record.physicalRoute === ownerRoute;
  }

  private sameRoute(
    candidate: ProcessRouteOwner | ProcessRecord | undefined,
    ownerPid: number,
    ownerRoute: SyncRpcCallerContext | undefined,
    remoteRecord = false,
  ): boolean {
    const candidatePid = remoteRecord
      ? (candidate as ProcessRecord | undefined)?.remoteOwnerPid
      : (candidate as ProcessRouteOwner | undefined)?.ownerPid;
    const candidateRoute = remoteRecord
      ? (candidate as ProcessRecord | undefined)?.remoteOwnerRoute
      : (candidate as ProcessRouteOwner | undefined)?.ownerRoute;
    return candidatePid === ownerPid && candidateRoute === ownerRoute;
  }

  private retirePhysicalRoutes(owner: ProcessRecord): void {
    const error = new Error(`Worker owner PID ${String(owner.pid)} closed`);
    const errors: unknown[] = [];
    const owns = (route: ProcessRouteOwner) =>
      this.isPhysicalOwner(owner, route.ownerPid, route.ownerRoute);
    try {
      this.cancelPhysicalPendingReservations(owner);
    } catch (failure) {
      errors.push(failure);
    }
    const forwarded = [...this.forwardedRoutes].filter(([, route]) => owns(route));
    const forwardedPids = new Set(forwarded.map(([pid]) => pid));
    for (const [pid, route] of forwarded) {
      if (forwardedPids.has(route.ppid)) continue;
      try {
        callRequiredUpstream(PROCESS_PEER_DEATH_RPC, { pid, message: error.message });
      } catch (failure) {
        errors.push(failure);
      } finally {
        this.deleteForwardedSubtree(pid);
      }
    }
    const remote = [...this.table.values()].filter(
      (record) =>
        record.remoteOwnerPid !== undefined &&
        this.isPhysicalOwner(owner, record.remoteOwnerPid, record.remoteOwnerRoute),
    );
    const remotePids = new Set(remote.map(({ pid }) => pid));
    for (const record of remote) {
      if (remotePids.has(record.ppid)) continue;
      try {
        record.peerFail(error);
      } catch (failure) {
        errors.push(failure);
      }
    }
    throwCollectedErrors(
      `Worker owner PID ${String(owner.pid)} descendant retirement failed`,
      errors,
    );
  }

  private deleteForwardedSubtree(pid: number): void {
    const descendants = [...this.forwardedRoutes]
      .filter(([, route]) => route.ppid === pid)
      .map(([childPid]) => childPid);
    for (const childPid of descendants) this.deleteForwardedSubtree(childPid);
    this.forwardedRoutes.get(pid)?.settled.abort();
    this.forwardedRoutes.delete(pid);
  }
}
export const globalProcessManager = new ProcessManager();
installProcessFederation(globalProcessManager);
export function readRootProcessSnapshot(): ProcessSnapshot[] {
  const upstream = readKernelSyncApi();
  return upstream === null || globalProcessManager[HAS_LOCAL_AUTHORITY]()
    ? globalProcessManager.snapshot()
    : decodeProcessSnapshot(upstream.call(PROCESS_SNAPSHOT_RPC, {}));
}

function rpcOwner(
  context: SyncRpcCallerContext | undefined,
  method: string,
): { readonly pid: number; readonly route: SyncRpcCallerContext } {
  return {
    pid: positivePid(context?.callerPid, `${method} caller`),
    route: context as SyncRpcCallerContext,
  };
}

export function installProcessFederation(manager: ProcessManager): void {
  const handlers = getKernelHandlers();
  const relayOptional = (method: string, payload: unknown): unknown => {
    const upstream = readKernelSyncApi();
    return upstream?.call(method, payload);
  };
  const relayKnown = (
    method: string,
    payload: unknown,
    pid: number,
    ownerPid: number,
    ownerRoute: SyncRpcCallerContext,
    state: 'reserved' | 'committed',
  ): unknown => {
    if (!manager[ROUTES_UPSTREAM](pid)) return undefined;
    manager[VALIDATE_FORWARDED](pid, ownerPid, ownerRoute, state, method);
    return callRequiredUpstream(method, payload);
  };
  const relayKnownTerminal = (
    method: string,
    payload: unknown,
    pid: number,
    ownerPid: number,
    ownerRoute: SyncRpcCallerContext,
    state: 'reserved' | 'committed',
    finalizeLocal: () => void,
  ): unknown => {
    const upstream = manager[ROUTES_UPSTREAM](pid);
    if (upstream) manager[VALIDATE_FORWARDED](pid, ownerPid, ownerRoute, state, method);
    const errors: unknown[] = [];
    let relayed: unknown;
    if (upstream) {
      try {
        relayed = callRequiredUpstream(method, payload);
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      finalizeLocal();
    } catch (error) {
      errors.push(error);
    }
    throwCollectedErrors(`${method} teardown failed`, errors);
    return relayed;
  };
  handlers.register(PROCESS_RESERVE_RPC, (payload, context) => {
    const record = rpcRecord(payload, ['command', 'ppid', 'cwd'], PROCESS_RESERVE_RPC);
    const ppid = positivePid(record.ppid, 'process.reserve ppid');
    const command = rpcString(record.command, 'process.reserve command');
    const cwd = rpcString(record.cwd, 'process.reserve cwd');
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_RESERVE_RPC);
    manager[VALIDATE_RESERVE_PARENT](ppid, ownerPid);
    const relayed = manager[ROUTES_UPSTREAM](ppid)
      ? callRequiredUpstream(PROCESS_RESERVE_RPC, payload)
      : undefined;
    if (relayed === undefined) {
      return manager.reserveRemoteProcess(command, ppid, cwd, ownerPid, ownerRoute);
    }
    const pid = positivePid(relayed, 'process.reserve relay reply');
    try {
      manager.reserveForwardedProcess(pid, command, ppid, cwd, ownerPid, ownerRoute);
    } catch (error) {
      try {
        callRequiredUpstream(PROCESS_ABORT_RPC, { pid });
      } catch (abortError) {
        throw new AggregateError([error, abortError], 'process.reserve rollback failed');
      }
      throw error;
    }
    return pid;
  });
  handlers.register(PROCESS_COMMIT_RPC, (payload, context) => {
    const record = rpcRecord(payload, ['pid'], PROCESS_COMMIT_RPC);
    const pid = positivePid(record.pid, 'process.commit pid');
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_COMMIT_RPC);
    const relayed = relayKnown(PROCESS_COMMIT_RPC, payload, pid, ownerPid, ownerRoute, 'reserved');
    manager.commitRemoteProcess(pid, ownerPid, ownerRoute);
    if (relayed !== undefined) return relayed;
    return null;
  });
  handlers.register(PROCESS_ABORT_RPC, (payload, context) => {
    const record = rpcRecord(payload, ['pid'], PROCESS_ABORT_RPC);
    const pid = positivePid(record.pid, 'process.abort pid');
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_ABORT_RPC);
    const relayed = relayKnownTerminal(
      PROCESS_ABORT_RPC,
      payload,
      pid,
      ownerPid,
      ownerRoute,
      'reserved',
      () => manager.abortRemoteProcess(pid, ownerPid, ownerRoute),
    );
    if (relayed !== undefined) return relayed;
    return null;
  });
  handlers.register(PROCESS_SETTLE_RPC, (payload, context) => {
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
    const signal =
      record.signal === null ? null : rpcString(record.signal, 'process.settle signal');
    if ((code === null) === (signal === null)) {
      throw new TypeError('process.settle requires exactly one of code or signal');
    }
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_SETTLE_RPC);
    const relayed = relayKnownTerminal(
      PROCESS_SETTLE_RPC,
      payload,
      pid,
      ownerPid,
      ownerRoute,
      'committed',
      () => manager.settleRemoteProcess(pid, ownerPid, code, signal, ownerRoute),
    );
    if (relayed !== undefined) return relayed;
    return null;
  });
  handlers.register(PROCESS_LISTENING_RPC, (payload, context) => {
    const record = rpcRecord(payload, ['pid', 'ports', 'previewScope'], PROCESS_LISTENING_RPC);
    const pid = positivePid(record.pid, 'process.listening pid');
    const previewScope =
      record.previewScope === null
        ? undefined
        : rpcString(record.previewScope, 'process.listening previewScope');
    let control: ProcessListeningControl;
    try {
      const frame = decodeIpcFrame({
        kind: 'control:listening',
        ports: record.ports,
        ...(previewScope === undefined ? {} : { previewScope }),
      });
      if (frame.kind !== 'control:listening') throw new TypeError('unreachable frame kind');
      control = {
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
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_LISTENING_RPC);
    const relayed = relayKnown(
      PROCESS_LISTENING_RPC,
      payload,
      pid,
      ownerPid,
      ownerRoute,
      'committed',
    );
    manager[ROUTE_REMOTE_LISTENING](pid, ownerPid, ownerRoute, control);
    if (relayed !== undefined) return relayed;
    return null;
  });
  handlers.register(PROCESS_PEER_DEATH_RPC, (payload, context) => {
    const record = rpcRecord(payload, ['pid', 'message'], PROCESS_PEER_DEATH_RPC);
    const pid = positivePid(record.pid, 'process.peer-death pid');
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_PEER_DEATH_RPC);
    const error = new Error(rpcString(record.message, 'process.peer-death message'));
    const relayed = relayKnownTerminal(
      PROCESS_PEER_DEATH_RPC,
      payload,
      pid,
      ownerPid,
      ownerRoute,
      'committed',
      () => manager[ROUTE_REMOTE_PEER_DEATH](pid, ownerPid, ownerRoute, error),
    );
    if (relayed !== undefined) return relayed;
    return null;
  });
  handlers.register(PROCESS_SIGNAL_RPC, (payload) => {
    const record = rpcRecord(payload, ['pid', 'signal'], PROCESS_SIGNAL_RPC);
    return manager.signal(
      positivePid(record.pid, 'process.signal pid'),
      record.signal === null ? null : decodeSignal(record.signal, 'process.signal signal'),
    );
  });
  handlers.register(PROCESS_SNAPSHOT_RPC, (payload) => {
    rpcRecord(payload, [], PROCESS_SNAPSHOT_RPC);
    const relayed = manager[HAS_LOCAL_AUTHORITY]()
      ? undefined
      : relayOptional(PROCESS_SNAPSHOT_RPC, payload);
    return relayed === undefined ? manager.snapshot() : relayed;
  });
}
