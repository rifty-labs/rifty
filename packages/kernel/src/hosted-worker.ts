/**
 * A Worker constructed, served and ended by the realm that serves its creator's ring: a
 * `worker_threads` thread (ADR-0647) or a child process. One nested in its creator neither starts,
 * reads a file nor takes a signal while the creator is blocked, and can outlive it (ADR-0548). The
 * creator builds the whole init and hands it up in the constructing call; stdio and messages stay
 * direct between the two.
 */

import { type PortTable, type SignalName, endRun, ownTarget } from '@riftydev/io';
import { type InputToCreator, type InputToHost, hostInput } from './hosted-input.ts';
import { EventEmitter } from './internal/event-emitter.ts';
import { getKernelDispatcher, getKernelHandlers } from './ipc/kernel-dispatcher.ts';
import { DEFAULT_PAYLOAD_CAPACITY, SabRing } from './ipc/sab-ring.ts';
import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import { kernelWorker } from './kernel-worker.ts';
import type { IpcFrame } from './process-control-frame.ts';
import { callRequiredUpstream } from './process-federation.ts';
import type { ProcessRoute } from './process-handle.ts';
import {
  DESCENDANT_SETTLEMENT_DEADLINE_MS,
  type ProcessRecord,
  type WorkerProcessTable,
  ownerEndedReason,
} from './process-record.ts';
import { type HostWorkerRequest, noteWorkerEnd, readKernelProcessSpec } from './shared-globals.ts';
import { registerThreadOutput } from './thread-output-rpc.ts';
import type { WorkerInitMessage } from './worker-entry.ts';
import { HostChannel, type WorkerLike, makeKernelWorker } from './worker-like.ts';
import { copyOf } from './worker-stdin.ts';
import {
  type WorkerOutputState,
  admitThreadWrite,
  markSignalled,
  workerOutputAttestation,
} from './worker-stdio-drain.ts';

const HOST_SET_TIMEOUT = /* @__PURE__ */ globalThis.setTimeout.bind(globalThis);

type ToCreator =
  /** The Worker's own events. */
  | { readonly type: 'message'; readonly data: unknown }
  | {
      readonly type: 'error';
      readonly message: string;
      readonly filename?: string;
      readonly lineno?: number;
    }
  | { readonly type: 'messageerror' }
  /** The last frame: its Worker is gone, ended by `signal` where one did. */
  | { readonly type: 'ended'; readonly signal?: string }
  /** A thread of the child wrote to its fd 1/2, behind so many of the child's own writes. */
  | {
      readonly type: 'output';
      readonly stream: 'stdout' | 'stderr';
      readonly bytes: Uint8Array;
      readonly behind: number;
    }
  | InputToCreator;

type ToHost =
  | { readonly type: 'resize'; readonly cols: number; readonly rows: number }
  | InputToHost;

/** The creator's side: Worker-shaped, with the lane both ends share for the Worker's life. */
export interface HostedWorker extends WorkerLike {
  tell(frame: ToHost): void;
  /** Everything but the Worker's own events, which are {@link WorkerLike}'s. */
  onframe: (frame: Exclude<ToCreator, { type: 'message' | 'error' | 'messageerror' }>) => void;
}

/**
 * One creator's Workers at the host, by the number the creator gave each: how to end it. `null`: its
 * end overtook its request. An entry goes when the creator ends that Worker, ended already or not.
 */
export type HostedWorkers = Map<number, (() => void) | null>;

/**
 * The creator's `terminate()`. A call, not a message: what the Worker held at the host (a file lock)
 * is free when it returns, as from a Worker of the creator's own.
 */
const END_HOSTED_WORKER_RPC = 'hosted-worker.end';

const hostedWorkers = new WeakMap<SyncRpcCallerContext, HostedWorkers>();

/** The realm that serves `creator`'s ring ends its Workers on request. */
export function serveHostedWorkers(creator: SyncRpcCallerContext, workers: HostedWorkers): void {
  hostedWorkers.set(creator, workers);
  getKernelHandlers().register(END_HOSTED_WORKER_RPC, (id, caller) => {
    const own = caller && hostedWorkers.get(caller);
    if (own === undefined || typeof id !== 'number') throw new Error('no such hosted Worker');
    const end = own.get(id);
    if (end === undefined) own.set(id, null);
    else own.delete(id);
    end?.();
    return null;
  });
}

export function endHostedWorkers(workers: HostedWorkers): void {
  for (const end of [...workers.values()]) end?.();
}

let lastId = 0;

/** `null` where no realm above serves this one. */
export function requestHostedWorker(child: boolean): HostedWorker | null {
  const host = readKernelProcessSpec()?.hostWorker;
  if (host === undefined) return null;
  const { port1, port2 } = new HostChannel();
  const id = ++lastId;
  const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
  const hosted: HostedWorker = {
    onframe: () => {},
    tell: (frame) => port1.postMessage(frame),
    postMessage(init, transfer = []) {
      host({ id, init, transfer, events: port2, child });
    },
    // The host closes the lane behind its last frame: a thread's write it counted is still to come.
    terminate() {
      callRequiredUpstream(END_HOSTED_WORKER_RPC, id);
    },
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      listeners.set(type, set.add(listener));
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  ownTarget(port1).onmessage = (ev) => {
    const frame = ev.data as ToCreator;
    if (frame.type !== 'message' && frame.type !== 'error' && frame.type !== 'messageerror') {
      hosted.onframe(frame);
      return;
    }
    for (const listener of [...(listeners.get(frame.type) ?? [])])
      listener({ ...frame, preventDefault() {} } as unknown as MessageEvent);
  };
  return hosted;
}

/** What the host knows of the creator, whatever its request says. */
export interface HostedCreator {
  /** Its process: a thread is that process to the host's handlers. */
  readonly pid: number;
  readonly ppid: number;
  /** Its ring's attachment. */
  readonly context: SyncRpcCallerContext;
  /** The host's process table, with that process in it. */
  readonly place?: { readonly table: WorkerProcessTable; readonly record: ProcessRecord };
}

/**
 * The host's side of one attested request; `null`: the creator says its own end. `siblings`: the
 * creator's Workers, which end with it.
 */
export function hostWorker(
  request: HostWorkerRequest | null,
  siblings: HostedWorkers,
  creator: HostedCreator,
): void {
  if (request === null) {
    endHostedWorkers(siblings);
    return;
  }
  const { events, id, child = false } = request;
  if (siblings.delete(id)) {
    events.close();
    return;
  }
  const tell = (frame: ToCreator): void => events.postMessage(frame);
  const workers: HostedWorkers = new Map();
  const cleanups: (() => void)[] = [];
  let live = true;
  const end = (signal?: string): void => {
    if (!live) return;
    live = false;
    endHostedWorkers(workers);
    for (const cleanup of cleanups.splice(0)) cleanup();
    tell({ type: 'ended', ...(signal && { signal }) });
    events.close();
  };
  siblings.set(id, end);
  const init = request.init as WorkerInitMessage;
  const { place } = creator;
  let process = place?.record;
  let pipe: ReturnType<typeof hostInput> | null = null;
  ownTarget(events).onmessage = (ev) => {
    const frame = ev.data as ToHost;
    if (frame.type !== 'resize') pipe?.accept(frame);
    else if (child && process !== undefined) {
      process.terminalSize = [frame.cols, frame.rows];
      process.onResize?.(frame.cols, frame.rows);
    }
  };
  try {
    if (child) {
      if (place === undefined) throw new Error('spawn: this host keeps no process table');
      // Its creator is ending, or ended it before this came: nothing to start.
      process = place.table.hostedProcess(init.spec.pid, creator.context) ?? undefined;
      if (process === undefined || process.terminationRequested) {
        // A signal came first: its parent settles it, as one killed while it ran.
        end(process?.signalCode ?? undefined);
        return;
      }
    }
    const { pid, ppid } = child && process ? process : creator;
    const control = new HostChannel();
    const input = init.spec.stdinMode === 'pull' ? new HostChannel() : null;
    const spec = {
      ...init.spec,
      pid,
      ppid,
      hostControl: control.port2,
      hostedThread: !child,
      ...(input === null ? {} : { stdio: { ...init.spec.stdio, stdin: input.port2 } }),
    };
    const ring = SabRing.attach(spec.syncRing, spec.payloadCapacity ?? DEFAULT_PAYLOAD_CAPACITY);
    const worker = makeKernelWorker(kernelWorker.url as string | URL);
    cleanups.push(() => {
      worker.terminate();
      noteWorkerEnd();
    });
    // Its ports are free in the call that ends it: its creator may block next.
    const { portTable } = init as { readonly portTable?: PortTable };
    if (portTable !== undefined) cleanups.push(() => endRun(portTable.run));
    const dispatcher = getKernelDispatcher();
    const context = dispatcher.attach(ring, {
      callerPid: pid,
      // Signalled, it may still wait for its children's end: its program runs no further.
      canResume: () => live && !(child && process?.terminationRequested),
    });
    serveHostedWorkers(context, workers);
    cleanups.unshift(() => dispatcher.detach(ring));
    if (input !== null) {
      const notify = (): void => input.port1.postMessage({ kind: 'stdin:ready' });
      pipe = hostInput(dispatcher, context, notify, tell);
      cleanups.unshift(pipe.dispose);
    }
    if (place !== undefined && process !== undefined) {
      const post = (frame: IpcFrame): boolean => {
        control.port1.postMessage(frame);
        return true;
      };
      const route = routeTo(place.record, post);
      if (child)
        takeProcess(place.table, process, context, route, post, {
          end,
          tell,
          output: spec.outputState,
        });
      else
        cleanups.unshift(admitThread(place.table, process, context, route, spec.outputState, end));
    }
    cleanups.push(() => control.port1.close());
    // Also what this realm started for it itself: a command a thread of it waits for.
    if (child && process && place) {
      const ended: ProcessRecord = process;
      const reason = ownerEndedReason(pid, { kind: 'exit', code: 0, cause: 'natural' });
      cleanups.push(() => place.table.retireOwnerDescendants(ended, reason));
    }
    const self: HostedCreator = {
      pid,
      ppid,
      context,
      ...(place && process ? { place: { table: place.table, record: process } } : {}),
    };
    /** It ended by itself; a signal it took before is still its end. */
    const endChild = (signal?: string): void => {
      if (!live || process?.killPendingCut?.()) return;
      // Not reaped yet: a signal changes nothing now.
      if (process) process.terminationRequested = true;
      end(signal);
    };
    const attestation = workerOutputAttestation(spec.outputState);
    worker.addEventListener('message', (ev) => {
      const frame = ev.data as {
        attestation?: unknown;
        type?: unknown;
        host?: HostWorkerRequest | null;
      } | null;
      // Guests share this channel: an unattested frame is theirs.
      if (frame?.attestation !== attestation || !live) return;
      const ended = frame.type === 'exit' || frame.host === null;
      if (frame.host === undefined) tell({ type: 'message', data: frame });
      else if (!child || frame.host !== null) hostWorker(frame.host, workers, self);
      // A process that ended holds nothing (a file lock), its parent blocked or not.
      if (child && ended) endChild();
    });
    worker.addEventListener('error', (ev) => {
      ev.preventDefault();
      // It took a signal, which ends it in Node before it could fail.
      if (child && process?.killPendingCut?.()) return;
      const { message, filename, lineno } = ev as unknown as ErrorEvent;
      tell({ type: 'error', message, filename, lineno });
      // Uncaught, so its end; the thread may be stopped inside a write, which the parent then releases.
      if (child) endChild('SIGKILL');
    });
    worker.addEventListener('messageerror', () => tell({ type: 'messageerror' }));
    worker.postMessage({ ...init, spec } satisfies WorkerInitMessage, [
      ...request.transfer,
      control.port2,
      ...(input === null ? [] : [input.port2]),
    ]);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    init.spec.stdio.ipc.postMessage({ kind: 'control:peer-closing', reason } satisfies IpcFrame);
  }
}

/** How the host reaches what runs in a hosted realm itself: a command it serves in place. */
function routeTo(above: ProcessRecord, post: (frame: IpcFrame) => boolean): ProcessRoute {
  return {
    // The nearest handle above is a realm's that this one started: the listening port's owner.
    emit: (event, ...args) =>
      (above.route ?? above.handle ?? undefined)?.emit(event, ...args) ?? false,
    controlKill: (pid, signal) => post({ kind: 'control:kill-tree', pid, signal }),
    controlSignal: (pid, signal: SignalName, dying) =>
      post({ kind: 'control:signal', signal, pid, ...(dying && { dying }) }),
  };
}

/**
 * The host's record of a child it started for another realm: a signal ends or reaches it here, its
 * parent blocked or not. The parent settles it, as wait(2) does.
 */
function takeProcess(
  table: WorkerProcessTable,
  record: ProcessRecord,
  context: SyncRpcCallerContext,
  route: ProcessRoute,
  post: (frame: IpcFrame) => boolean,
  worker: {
    end(signal: string): void;
    tell(frame: ToCreator): void;
    readonly output: WorkerOutputState;
  },
): void {
  record.physicalRoute = context;
  record.route = route;
  record.catchSignal = (signal) => post({ kind: 'control:signal', signal });
  // As into a pipe: the thread goes on, its process's parent reading or not.
  record.writeOutput = async (stream, bytes) => {
    const behind = admitThreadWrite(worker.output);
    worker.tell({ type: 'output', stream, bytes: copyOf(bytes, 0, bytes.length), behind });
  };
  record.signalled = (signal) => markSignalled(worker.output, signal);
  announceTo(record, route);
  let kill: (() => void) | null = null;
  record.terminate = (signal, afterDescendants) => {
    if (kill !== null || !table.isLive(record)) return false;
    record.terminationRequested = true;
    kill = () => worker.end(signal);
    if (afterDescendants === undefined) kill();
    else {
      // Their last output passes through it.
      HOST_SET_TIMEOUT(kill, DESCENDANT_SETTLEMENT_DEADLINE_MS);
      void afterDescendants.then(kill);
    }
    return true;
  };
  record.killPendingCut = () => {
    kill?.();
    return kill !== null;
  };
  table.admit(record);
}

/** Its program stops at the word in its output state, or, waiting for its loop, at the frame. */
function announceTo(record: ProcessRecord, route: ProcessRoute): void {
  record.announceDying = (signal) => {
    record.signalled?.(signal);
    route.controlSignal?.(record.pid, signal, true);
  };
}

/** A thread in its host's table: how the host reaches the processes the thread's realm serves. */
function admitThread(
  table: WorkerProcessTable,
  creator: ProcessRecord,
  context: SyncRpcCallerContext,
  route: ProcessRoute,
  output: WorkerOutputState,
  end: () => void,
): () => void {
  registerThreadOutput(getKernelDispatcher(), context, creator);
  const { pid, ppid, upstreamAuthority, command, cwd } = creator;
  const record: ProcessRecord = {
    pid,
    ppid,
    treeParentPid: pid,
    published: false,
    upstreamAuthority,
    physicalRoute: context,
    command,
    hostOwned: false,
    cwd,
    exitCode: null,
    signalCode: null,
    parentToChild: new EventEmitter(),
    handle: null,
    route,
    abortController: new AbortController(),
    terminationRequested: false,
    terminate() {
      end();
      return true;
    },
    fail: () => false,
    peerFail: () => false,
    signalled: (signal) => markSignalled(output, signal),
  };
  announceTo(record, route);
  table.admit(record);
  return () => {
    record.terminationRequested = true;
    table.retire(record, [record.parentToChild]);
  };
}
