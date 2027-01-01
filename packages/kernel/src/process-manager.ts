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
import { queueMicrotask } from '@riftydev/io/internal';
import { EventEmitter } from './internal/event-emitter.ts';
import { getKernelHandlers } from './ipc/kernel-dispatcher.ts';
import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import { kernelWorker, kernelWorkerNotConfigured } from './kernel-worker.ts';
import { positivePid, rpcRecord } from './process-control-frame.ts';
import { endedReason } from './process-ended-reason.ts';
import {
  PROCESS_ABORT_RPC,
  PROCESS_CAUGHT_SIGNALS_RPC,
  PROCESS_COMMIT_RPC,
  PROCESS_LISTENING_RPC,
  PROCESS_PEER_DEATH_RPC,
  PROCESS_RESERVE_RPC,
  PROCESS_SETTLE_RPC,
  PROCESS_SIGNAL_RPC,
  PROCESS_SNAPSHOT_RPC,
  childRefused,
  decodeCaughtSignals,
  decodeProcessListening,
  decodeProcessSettlement,
  reserveProcessFederation,
  rpcOwner,
} from './process-federation.ts';
import type {
  ProcessHandle,
  ProcessIO,
  ProcessListeningControl,
  ProcessRoute,
  ProcessSnapshot,
  SameRealmProcessHandle,
  WorkerProcessHandle,
} from './process-handle.ts';
import { awaitReap, laterLoop } from './process-reap.ts';
import {
  type ProcessFederationLease,
  type ProcessRecord,
  type WorkerProcessTable,
  throwCollectedErrors,
} from './process-record.ts';
import {
  ALL_SIGNALS,
  FIRST_PID,
  SignalDelivery,
  type SignalOutcome,
  decodeSignal,
  firstPidAt,
  pidAfter,
  signalBit,
} from './process-signals.ts';
import { decodeProcessSnapshot, rpcString, tableLine } from './process-snapshot.ts';
import { guestDied, isRealmProcess, readKernelSyncApi } from './shared-globals.ts';
import type { SpawnWorkerSpec } from './spawn-worker.ts';

export { DESCENDANT_SETTLEMENT_DEADLINE_MS } from './process-record.ts';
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

export interface SpawnOptions {
  /** Working directory for the child. Defaults to the parent's cwd. */
  cwd?: string;
  threadIdentity?: { readonly pid: number; readonly ppid: number };
  federated?: boolean;
  /** execve: the Worker takes the place and pid of `ppid`, a childless handler process. */
  replace?: boolean;
  /** The host's own process, not a guest's: a guest's signal gets EPERM. */
  hostOwned?: boolean;
  /**
   * A program without a Worker (`sh`), whose code stops on `io.signal`: a signal ends it alone, as
   * kill(2) does. Its children go on: this realm started them, not the program.
   */
  childrenOutlive?: boolean;
  /** A host-managed Worker uses the existing process federation authority. */
  remoteControl?: {
    readonly context: SyncRpcCallerContext;
    kill(pid: number, signal: string): boolean;
    signal(pid: number, signal: SignalName): boolean;
  };
}

/** Root cwd for processes that have no parent. */
export const DEFAULT_CWD = '/workspace';

const ROUTE_REMOTE_LISTENING = Symbol('ProcessManager.routeRemoteListening');
const ROUTE_REMOTE_PEER_DEATH = Symbol('ProcessManager.routeRemotePeerDeath');
const HAS_LOCAL_AUTHORITY = Symbol('ProcessManager.hasLocalAuthority');

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) =>
    signal.addEventListener('abort', () => resolve(), { once: true }),
  );
}

/** One per realm, {@link globalProcessManager}: it answers all its Workers' calls, by pid (README). */
export class ProcessManager {
  private nextPid = FIRST_PID; // PID 1 is reserved for the main worker.
  private readonly table: Map<number, ProcessRecord> = new Map();
  /**
   * PIDs whose terminal callbacks still run. The record has left `table`, but a child spawned by an
   * `'exit'`/`'close'` listener would join a subtree the kill already swept: nothing would reap it.
   */
  private readonly settlingPids = new Set<number>();
  private readonly hiddenThreads = new Set<ProcessRecord>();
  private readonly pendingRemote = new Map<
    number,
    {
      readonly command: string;
      readonly ppid: number;
      readonly cwd: string;
    } & ProcessRouteOwner
  >();
  private readonly physicalRoutes = new WeakMap<SyncRpcCallerContext, ProcessRecord>();
  readonly signals = new SignalDelivery({
    processes: () => this.table.values(),
    isLive: (record) => this.isLive(record),
    end: (record, signal) => this.killRecordTree(record, signal),
    send: (pid, signal) => this.signal(pid, signal),
    threads: ({ pid }) => [...this.hiddenThreads].filter((thread) => thread.pid === pid),
    caller: (context) => this.physicalRoutes.get(context),
  });
  /** What a Worker process asks of this manager (`worker-process.ts`). */
  private readonly workerTable: WorkerProcessTable = {
    admit: (record) => this.admit(record),
    isLive: (record) => this.isLive(record),
    killRecordTree: (record, signal) => this.killRecordTree(record, signal),
    signals: this.signals,
    signal: (pid, signal) => this.signal(pid, signal),
    hostedProcess: (pid, creator) => this.hostedProcess(pid, creator),
    failRecord: (record, code) => this.failRecord(record, code),
    terminateDescendants: (pid, signal) => this.terminateDescendants(pid, signal),
    retireOwnerDescendants: (record, error) => this.retireOwnerDescendants(record, error),
    retire: (record, emitters) => this.retire(record, emitters),
    finalize: (record, handle, emitters) => this.finalize(record, handle, emitters),
    finishSettlement: (record, errors, publish) => this.finishSettlement(record, errors, publish),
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
      command = command;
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
        return manager.signals.one(record, signal);
      }
      signalTree(signal: SignalName): boolean {
        return manager.signals.tree(record, signal);
      }
      readonly controlKill = options.remoteControl?.kill.bind(options.remoteControl);
      readonly controlSignal = options.remoteControl?.signal.bind(options.remoteControl);
    }

    const handle = new Handle();
    const settle = (code: number | null, signal: string | null, ofSignal = false): boolean => {
      if (!manager.isLive(record) || record.zombie !== undefined) return false;
      record.terminationRequested = true;
      const errors: unknown[] = [];
      const outcomePublished = handle.exitCode !== null || handle.signalCode !== null;
      // Dead of `dyingOf` already, whatever its program does while its descendants end.
      const signalCode = outcomePublished ? handle.signalCode : (record.dyingOf ?? signal);
      const exitCode = outcomePublished ? handle.exitCode : signalCode === null ? code : null;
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
      const hear = (): void => {
        record.zombie = undefined;
        const heard = handle.exitCode !== null || handle.signalCode !== null;
        if (!heard) {
          handle.exitCode = exitCode;
          handle.signalCode = signalCode;
          try {
            handle.emit('exit', exitCode, signalCode);
          } catch (error) {
            errors.push(error);
          }
        }
        if (!heard || record.dyingOf !== undefined) {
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
      };
      // Dead: a zombie until its parent, a Node program with a loop, hears it (ADR-0749).
      const loop = outcomePublished ? undefined : laterLoop(handle, ofSignal);
      if (loop === undefined) hear();
      else {
        // Nothing of it runs: what its code still writes or is sent goes nowhere.
        for (const emitter of [parentToChild, childToParent]) retireEventEmitterListeners(emitter);
        record.zombie = awaitReap(ppid, loop, ofSignal, hear);
        throwCollectedErrors(`Process PID ${String(pid)} death failed`, errors.splice(0));
      }
      return true;
    };
    record.terminate = (signal) =>
      ((handle.exitCode === null && handle.signalCode === null) || record.dyingOf !== undefined) &&
      settle(null, signal, true);
    if (options.childrenOutlive) {
      record.dieAlone = (signal) => {
        record.diedAlone = true;
        const hear = (): void => {
          if (handle.exitCode !== null || handle.signalCode !== null) return; // With its last child.
          handle.signalCode = signal;
          handle.emit('exit', null, signal);
        };
        const loop = laterLoop(handle, true);
        if (loop === undefined) hear();
        else awaitReap(ppid, loop, true, hear);
      };
    }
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
    record.announceDying = () => abortController.abort(endedReason());
    this.admit(record);
    try {
      federation?.commit();
    } catch (error) {
      record.terminate('SIGTERM');
      federation?.abort();
      throw error;
    }

    const io: ProcessIO = {
      complete: (code) => !this.signals.isWaiting(record) && settle(code, null),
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
      onSignal(catchSignal, only) {
        if (!manager.isLive(record)) return;
        record.catchSignal = catchSignal;
        record.caughtSignals = !catchSignal ? 0 : only ? signalBit(only) : ALL_SIGNALS;
        federation?.caughtSignals(record.caughtSignals); // It answers when asked.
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
      if (manager.isLive(record) && !manager.signals.isWaiting(record)) {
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

  /** Drop the record and all listeners; callers still read the handle's `exitCode`. Idempotent. */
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
    this.signals.retired(record);
    const errors: unknown[] = [];
    const { unlisten } = record;
    record.unlisten = undefined; // Its listener may end this process again.
    try {
      unlisten?.();
    } catch (error) {
      errors.push(error);
    }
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
    if (
      parent?.terminationRequested === true ||
      parent?.handle?.signalCode ||
      this.settlingPids.has(ppid)
    ) {
      throw new Error(`spawn: PID ${String(ppid)} is terminating and cannot admit a new child`);
    }
  }

  /** Spawn into its own Worker realm (ADR-0011). See `spawnWithWorkerInput`. */
  spawnWorker(
    command: string,
    spec: SpawnWorkerSpec,
    parent = 1,
    options: SpawnOptions = {},
  ): WorkerProcessHandle {
    const thread = options.threadIdentity;
    if (thread === undefined) this.assertAdmitsChild(parent);
    const workers = this.workers();
    const replaced = options.replace ? this.table.get(parent) : undefined;
    const ppid = replaced?.ppid ?? parent;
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
    });
  }

  /** The size of the terminal `caller` has, now and at each change: blocked, it cannot pass it on. */
  watchCallerSize(
    caller: SyncRpcCallerContext,
    listener: (cols: number, rows: number) => void,
  ): () => void {
    const record = this.physicalRoutes.get(caller);
    if (record) record.onResize = listener;
    if (record?.terminalSize) listener(...record.terminalSize);
    return () => {
      if (record) record.onResize = undefined;
    };
  }

  private workers(): NonNullable<typeof kernelWorker.processes> {
    if (kernelWorker.processes === null) throw kernelWorkerNotConfigured();
    return kernelWorker.processes;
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
    return [...this.table.values()].flatMap(({ handle, zombie }) => (zombie ? [] : (handle ?? [])));
  }

  snapshot(): ProcessSnapshot[] {
    return [
      { pid: 1, ppid: 0, command: 'rifty' },
      // A zombie is dead: not a process of the table's readers (ADR-0749).
      ...[...this.table.values()].flatMap(({ published, zombie, pid, ppid, command, handle }) =>
        published && !zombie ? [{ pid, ppid, command: tableLine(handle?.command ?? command) }] : [],
      ),
    ];
  }

  kill(pid: number, signal = 'SIGTERM'): boolean {
    const record = this.table.get(pid); // ADR-0347: manager confirms settlement; handles admit once.
    // TODO(backlog: kernel/sigkill-escalation-after-accepted-outcome): escalation stops the
    // writer after the descendant barrier but preserves the accepted end.
    const accepted =
      record !== undefined && (this.killRecordTree(record, signal) || record.terminationRequested);
    record?.zombie?.reapNow(); // The host's end of it: no parent hears it later (ADR-0749).
    return accepted;
  }

  /**
   * kill(2) from any realm, `tree`: to each descendant too. The realm that runs the program answers,
   * else the root ledger, that the signal was sent; a listener runs in its process's own time.
   */
  signal(pid: number, signal: SignalName | null, tree = false): SignalOutcome {
    const record = this.table.get(pid);
    const { exitCode = null, signalCode = null } = record?.handle ?? {};
    // Its `'exit'` event is running, the root may not know yet: Node has reaped it.
    if ((exitCode ?? signalCode) !== null || this.settlingPids.has(pid)) return 'ESRCH';
    const upstream = readKernelSyncApi();
    // A program this realm runs gets it now, ahead of what an earlier signal in the same turn ended;
    // a Worker of its is the host's (ADR-0666), and what a tree's processes catch the root knows.
    const own = record?.handle?.kind === 'same-realm' && !tree;
    if (upstream !== null && !own && !this[HAS_LOCAL_AUTHORITY]()) {
      return upstream.call(PROCESS_SIGNAL_RPC, { pid, signal, tree }) as SignalOutcome;
    }
    if (pid === 1) return signal === null ? 'ok' : 'EPERM';
    if (record === undefined) return this.pendingRemote.has(pid) ? 'ok' : 'ESRCH';
    if (record.hostOwned) return 'EPERM';
    if (signal !== null) this.signals[tree ? 'tree' : 'one'](record, signal);
    return 'ok';
  }

  /**
   * The root's signal for a process this realm runs itself; `dying`: what that process ends of once
   * its descendants are gone, this realm's own process too.
   */
  signalHosted(pid: number, signal: SignalName, dying?: true): void {
    const record = this.table.get(pid);
    if (record !== undefined) this.signals[dying ? 'dying' : 'one'](record, signal);
    else if (dying && isRealmProcess(pid)) guestDied();
    else {
      // A no-COI realm's children report to the root past it: the process, if it lives, is below.
      for (const { handle } of this.table.values()) handle?.controlSignal?.(pid, signal, dying);
    }
  }

  /** `exec` in `pid`, a program this realm runs: its child `program` stands for it from here on. */
  replaced(pid: number, program: number): void {
    const record = this.table.get(pid);
    if (record !== undefined) record.replacedBy = program;
  }

  /** The root ledger of a stored project: pids do not repeat those of its earlier sessions. */
  startPidsAt(now: number): void {
    this.nextPid = firstPidAt(now);
  }

  private allocateLocalPid(): number {
    let pid = this.nextPid;
    while (this.table.has(pid) || this.pendingRemote.has(pid)) pid = pidAfter(pid);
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
      throw childRefused(PROCESS_RESERVE_RPC, ppid, ownerPid, this.table.get(ppid));
    }
    const pid = this.allocateLocalPid();
    this.pendingRemote.set(pid, {
      command,
      ppid,
      cwd,
      ownerPid,
      ...(ownerRoute === undefined ? {} : { ownerRoute }),
    });
    return pid;
  }

  commitRemoteProcess(
    pid: number,
    ownerPid: number,
    ownerRoute?: SyncRpcCallerContext,
    hosted = false,
  ): void {
    // Its host started it first: the request to host it says the same.
    if (this.sameRoute(this.table.get(pid), ownerPid, ownerRoute, true)) return;
    const pending = this.pendingRemote.get(pid);
    if (pending === undefined || !this.sameRoute(pending, ownerPid, ownerRoute)) {
      throw new Error(`process.commit: PID ${pid} has no matching reservation`);
    }
    if (!this.ownsProcess(ownerPid, pending.ppid)) {
      this.pendingRemote.delete(pid);
      const { ppid } = pending;
      throw childRefused(PROCESS_COMMIT_RPC, ppid, ownerPid, this.table.get(ppid));
    }
    this.pendingRemote.delete(pid);
    const { command, cwd, ppid } = pending;
    const record: ProcessRecord = {
      pid,
      ppid,
      treeParentPid: ppid,
      published: true,
      upstreamAuthority: false,
      remoteOwnerPid: ownerPid,
      ...(ownerRoute === undefined ? {} : { remoteOwnerRoute: ownerRoute }),
      hosted,
      command,
      hostOwned: false,
      caughtSignals: 0,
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
      if (hosted) record.signalCode = signal;
      else if (!this.physicalOwnerHandle(ownerPid, ownerRoute)?.controlKill?.(pid, signal))
        return false;
      record.terminationRequested = true;
      killRequested = signal;
      return true;
    };
    record.killPendingCut = () => record.terminate('SIGKILL');
    if (!hosted) {
      const tell = (signal: SignalName, dying?: true): boolean =>
        this.physicalOwnerHandle(ownerPid, ownerRoute)?.controlSignal?.(pid, signal, dying) ??
        false;
      record.catchSignal = (signal) => tell(signal);
      record.announceDying = (signal) => tell(signal, true);
    }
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

  private hostedProcess(pid: number, creator: SyncRpcCallerContext): ProcessRecord | null {
    try {
      this.commitRemoteProcess(pid, creator.callerPid ?? 1, creator, true);
    } catch {
      return null;
    }
    return this.table.get(pid) ?? null;
  }

  /** What a process says its listeners take, before it runs on; `pid`: one its realm runs itself. */
  catchSignals(process: SyncRpcCallerContext, mask: number, pid?: number): void {
    const record = pid === undefined ? this.physicalRoutes.get(process) : this.table.get(pid);
    if (pid !== undefined && record?.remoteOwnerRoute !== process) return;
    if (record?.published) record.caughtSignals = mask;
  }

  hasPendingRemoteProcess(pid: number): boolean {
    return this.pendingRemote.has(pid);
  }

  [HAS_LOCAL_AUTHORITY](): boolean {
    return [...this.table.values()].some((record) => record.published && !record.upstreamAuthority);
  }

  [ROUTE_REMOTE_LISTENING](
    pid: number,
    ownerPid: number,
    ownerRoute: SyncRpcCallerContext | undefined,
    control: ProcessListeningControl,
  ): void {
    const record = this.table.get(pid);
    if (!this.sameRoute(record, ownerPid, ownerRoute, true)) {
      throw new Error(`process.listening: PID ${pid} has no matching remote owner`);
    }
    const route = this.physicalOwnerHandle(ownerPid, ownerRoute);
    if (route?.controlKill === undefined) {
      throw new Error(`process.listening: owner PID ${ownerPid} has no live worker route`);
    }
    route.emit('control:listening', { ...control, pid });
    if (record !== undefined)
      record.unlisten = control.ports.length
        ? () =>
            route.emit('control:listening', { pid, ports: [] } satisfies ProcessListeningControl)
        : undefined;
  }

  [ROUTE_REMOTE_PEER_DEATH](
    pid: number,
    ownerPid: number,
    ownerRoute: SyncRpcCallerContext | undefined,
    error: Error,
  ): void {
    const record = this.table.get(pid);
    if (!this.sameRoute(record, ownerPid, ownerRoute, true)) {
      throw new Error(`process.peer-death: PID ${pid} has no matching remote owner`);
    }
    const owner = this.physicalOwnerHandle(ownerPid, ownerRoute);
    if (owner?.controlKill === undefined) {
      throw new Error(`process.peer-death: owner PID ${ownerPid} has no live worker route`);
    }
    record?.peerFail(error);
  }

  settleRemoteProcess(
    pid: number,
    ownerPid: number,
    code: number | null,
    signal: string | null,
    ownerRoute?: SyncRpcCallerContext,
  ): void {
    const record = this.table.get(pid);
    if (!record || !this.sameRoute(record, ownerPid, ownerRoute, true)) return;
    const errors: unknown[] = [];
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
      return record.killPendingCut?.() ?? false;
    }
    record.terminationRequested = true;
    const errors: unknown[] = [];
    record.signalled?.(signal);
    this.cancelPhysicalPendingReservations(record);
    try {
      if (record.published) this.terminateDescendants(record.pid, signal);
      else this.terminatePhysicalRemoteRecords(record, signal);
    } catch (error) {
      errors.push(error);
    }
    const descendantSettlement =
      signal === 'SIGKILL' ? undefined : this.waitForPhysicalRemoteDescendants(record);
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
      if (!child.terminationRequested) child.signalled?.(signal);
      try {
        this.terminateDescendants(child.pid, signal, visited, retireLocal);
      } catch (error) {
        errors.push(error);
      }
      if (!this.isLive(child)) continue;
      this.cancelPhysicalPendingReservations(child);
      try {
        if (!child.terminationRequested) {
          const afterDescendants =
            signal === 'SIGKILL' ? undefined : this.waitForPhysicalRemoteDescendants(child);
          child.terminate(signal, afterDescendants);
        } else if (signal === 'SIGKILL') child.killPendingCut?.();
        child.zombie?.reapNow(); // An ancestor ends: no one is left to hear it later.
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
    for (const [pid, { ownerPid, ownerRoute }] of this.pendingRemote) {
      if (this.isPhysicalOwner(owner, ownerPid, ownerRoute)) this.pendingRemote.delete(pid);
    }
  }

  private waitForPhysicalRemoteDescendants(owner: ProcessRecord): Promise<void> | undefined {
    const barriers = [...this.table.values()]
      .filter(
        (record) =>
          record.terminationRequested &&
          record.remoteOwnerPid !== undefined &&
          this.isPhysicalOwner(owner, record.remoteOwnerPid, record.remoteOwnerRoute),
      )
      .map(({ abortController }) => waitForAbort(abortController.signal));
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
      if (record?.terminationRequested === true) return false;
      if (cursor === ownerPid) return true;
      seen.add(cursor);
      if (record === undefined) return false;
      cursor = record.ppid;
    }
    return false;
  }

  private physicalOwnerHandle(
    ownerPid: number,
    ownerRoute?: SyncRpcCallerContext,
  ): ProcessRoute | undefined {
    const record =
      ownerRoute === undefined ? this.table.get(ownerPid) : this.physicalRoutes.get(ownerRoute);
    return record?.route ?? record?.handle ?? undefined;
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
    this.cancelPhysicalPendingReservations(owner);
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
}
export const globalProcessManager = new ProcessManager();
installProcessFederation(globalProcessManager);
export function readRootProcessSnapshot(): ProcessSnapshot[] {
  const upstream = readKernelSyncApi();
  return upstream === null || globalProcessManager[HAS_LOCAL_AUTHORITY]()
    ? globalProcessManager.snapshot()
    : decodeProcessSnapshot(upstream.call(PROCESS_SNAPSHOT_RPC, {}));
}

export function installProcessFederation(manager: ProcessManager): void {
  const handlers = getKernelHandlers();
  handlers.register(PROCESS_RESERVE_RPC, (payload, context) => {
    const record = rpcRecord(payload, ['command', 'ppid', 'cwd'], PROCESS_RESERVE_RPC);
    const ppid = positivePid(record.ppid, 'process.reserve ppid');
    const command = rpcString(record.command, 'process.reserve command');
    const cwd = rpcString(record.cwd, 'process.reserve cwd');
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_RESERVE_RPC);
    return manager.reserveRemoteProcess(command, ppid, cwd, ownerPid, ownerRoute);
  });
  handlers.register(PROCESS_COMMIT_RPC, (payload, context) => {
    const hosted = (payload as { hosted?: unknown } | null)?.hosted === true;
    const record = rpcRecord(payload, hosted ? ['pid', 'hosted'] : ['pid'], PROCESS_COMMIT_RPC);
    const pid = positivePid(record.pid, 'process.commit pid');
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_COMMIT_RPC);
    manager.commitRemoteProcess(pid, ownerPid, ownerRoute, hosted);
    return null;
  });
  handlers.register(PROCESS_ABORT_RPC, (payload, context) => {
    const record = rpcRecord(payload, ['pid'], PROCESS_ABORT_RPC);
    const pid = positivePid(record.pid, 'process.abort pid');
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_ABORT_RPC);
    manager.abortRemoteProcess(pid, ownerPid, ownerRoute);
    return null;
  });
  handlers.register(PROCESS_SETTLE_RPC, (payload, context) => {
    const { pid, code, signal } = decodeProcessSettlement(payload);
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_SETTLE_RPC);
    manager.settleRemoteProcess(pid, ownerPid, code, signal, ownerRoute);
    return null;
  });
  handlers.register(PROCESS_LISTENING_RPC, (payload, context) => {
    const control = decodeProcessListening(payload);
    const { pid } = control;
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_LISTENING_RPC);
    manager[ROUTE_REMOTE_LISTENING](pid, ownerPid, ownerRoute, control);
    return null;
  });
  handlers.register(PROCESS_PEER_DEATH_RPC, (payload, context) => {
    const record = rpcRecord(payload, ['pid', 'message'], PROCESS_PEER_DEATH_RPC);
    const pid = positivePid(record.pid, 'process.peer-death pid');
    const { pid: ownerPid, route: ownerRoute } = rpcOwner(context, PROCESS_PEER_DEATH_RPC);
    const error = new Error(rpcString(record.message, 'process.peer-death message'));
    manager[ROUTE_REMOTE_PEER_DEATH](pid, ownerPid, ownerRoute, error);
    return null;
  });
  handlers.register(PROCESS_SIGNAL_RPC, (payload) => {
    const { pid, signal, tree } = rpcRecord(payload, ['pid', 'signal', 'tree'], PROCESS_SIGNAL_RPC);
    const name = signal === null ? null : decodeSignal(signal, 'process.signal signal');
    return manager.signal(positivePid(pid, 'process.signal pid'), name, tree === true);
  });
  handlers.register(PROCESS_SNAPSHOT_RPC, (payload) => {
    rpcRecord(payload, [], PROCESS_SNAPSHOT_RPC);
    return manager.snapshot();
  });
  handlers.register(PROCESS_CAUGHT_SIGNALS_RPC, (payload, context) => {
    const { mask, pid } = decodeCaughtSignals(payload);
    manager.catchSignals(rpcOwner(context, PROCESS_CAUGHT_SIGNALS_RPC).route, mask, pid);
    return null;
  });
}
