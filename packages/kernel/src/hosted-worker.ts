/**
 * A `worker_threads` Worker constructed and served by the realm that serves its creator's ring
 * (ADR-0647): one nested in its creator neither starts nor reads a file while the creator waits in
 * `Atomics.wait`. The creator builds the whole init and hands it up in the constructing call; stdio
 * and messages stay direct between the two.
 */

import type { SignalName } from '@riftydev/io';
import { EventEmitter } from './internal/event-emitter.ts';
import { getKernelDispatcher, getKernelHandlers } from './ipc/kernel-dispatcher.ts';
import { DEFAULT_PAYLOAD_CAPACITY, SabRing } from './ipc/sab-ring.ts';
import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import { kernelWorker } from './kernel-worker.ts';
import type { IpcFrame } from './process-control-frame.ts';
import { callRequiredUpstream } from './process-federation.ts';
import type { ProcessRecord, WorkerProcessTable } from './process-record.ts';
import { type HostWorkerRequest, readKernelProcessSpec } from './shared-globals.ts';
import { registerThreadOutput } from './thread-output-rpc.ts';
import type { WorkerInitMessage } from './worker-entry.ts';
import { type WorkerLike, makeKernelWorker } from './worker-like.ts';
import { workerOutputAttestation } from './worker-stdio-drain.ts';

/** Host to creator: the Worker's own events. */
type Relayed =
  | { readonly type: 'message'; readonly data: unknown }
  | {
      readonly type: 'error';
      readonly message: string;
      readonly filename?: string;
      readonly lineno?: number;
    }
  | { readonly type: 'messageerror' };

/** The host's process table takes the thread in; returns its removal. */
export type AdmitHostedThread = (
  context: SyncRpcCallerContext,
  control: MessagePort,
  end: () => void,
) => () => void;

/**
 * One creator's threads at the host, by the number the creator gave each: how to end it. `null`: its
 * end overtook its request.
 */
export type HostedThreads = Map<number, (() => void) | null>;

/**
 * The creator's `terminate()`. A call, not a message: what the thread held at the host (a file lock)
 * is free when it returns, as from a Worker of the creator's own.
 */
export const END_HOSTED_THREAD_RPC = 'worker-thread.end';

const hostedThreads = new WeakMap<SyncRpcCallerContext, HostedThreads>();

/** The realm that serves `creator`'s ring ends its threads on request. */
export function serveHostedThreads(creator: SyncRpcCallerContext, threads: HostedThreads): void {
  hostedThreads.set(creator, threads);
  getKernelHandlers().register(END_HOSTED_THREAD_RPC, (id, caller) => {
    const own = caller && hostedThreads.get(caller);
    if (own === undefined || typeof id !== 'number') throw new Error('no such hosted thread');
    const end = own.get(id);
    if (end) end();
    else own.set(id, null);
    return null;
  });
}

export function endHostedThreads(threads: HostedThreads): void {
  for (const end of [...threads.values()]) end?.();
}

let lastId = 0;

/** The creator's side: a Worker-shaped handle; `null` where no realm above serves this one. */
export function requestHostedWorker(): WorkerLike | null {
  const host = readKernelProcessSpec()?.hostWorker;
  if (host === undefined) return null;
  const { port1, port2 } = new MessageChannel();
  const id = ++lastId;
  const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
  port1.onmessage = (ev) => {
    const frame = ev.data as Relayed;
    for (const listener of [...(listeners.get(frame.type) ?? [])])
      listener({ ...frame, preventDefault() {} } as unknown as MessageEvent);
  };
  return {
    postMessage(init, transfer = []) {
      host({ id, init, transfer, events: port2 });
    },
    terminate() {
      port1.close();
      callRequiredUpstream(END_HOSTED_THREAD_RPC, id);
    },
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      listeners.set(type, set.add(listener));
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
}

/** What the host settles for a thread, whatever its creator's request says. */
export interface HostedThreadPlace {
  /** The creator's process: a thread is that process to the host's handlers. */
  readonly pid: number;
  readonly ppid: number;
  readonly relayed: boolean;
  readonly admit: AdmitHostedThread | undefined;
}

/**
 * The host's side of one attested request; `null`: the creator says its own end. `siblings`: the
 * creator's threads, which end with it; this one joins until its own end.
 */
export function hostWorker(
  request: HostWorkerRequest | null,
  siblings: HostedThreads,
  place: HostedThreadPlace,
): void {
  if (request === null) {
    endHostedThreads(siblings);
    return;
  }
  const { events, id } = request;
  if (siblings.delete(id)) {
    events.close();
    return;
  }
  const relay = (frame: Relayed): void => events.postMessage(frame);
  const threads: HostedThreads = new Map();
  const cleanups: (() => void)[] = [];
  const end = (): void => {
    if (!siblings.delete(id)) return;
    endHostedThreads(threads);
    for (const cleanup of cleanups.splice(0)) cleanup();
    events.close();
  };
  siblings.set(id, end);
  const init = request.init as WorkerInitMessage;
  try {
    const { pid, ppid, relayed, admit } = place;
    const spec = { ...init.spec, pid, ppid, relayed };
    const control = new MessageChannel();
    const ring = SabRing.attach(spec.syncRing, spec.payloadCapacity ?? DEFAULT_PAYLOAD_CAPACITY);
    const worker = makeKernelWorker(kernelWorker.url as string | URL);
    cleanups.push(() => worker.terminate());
    const dispatcher = getKernelDispatcher();
    const context = dispatcher.attach(ring, {
      callerPid: pid,
      canResume: () => siblings.get(id) === end,
    });
    serveHostedThreads(context, threads);
    cleanups.unshift(() => dispatcher.detach(ring));
    if (admit !== undefined) cleanups.unshift(admit(context, control.port1, end));
    cleanups.push(() => control.port1.close());
    const attestation = workerOutputAttestation(spec.outputState);
    worker.addEventListener('message', (ev) => {
      const frame = ev.data as { attestation?: unknown; host?: HostWorkerRequest | null } | null;
      // Guests share this channel: an unattested frame is theirs.
      if (frame?.attestation !== attestation || siblings.get(id) !== end) return;
      if (frame.host === undefined) relay({ type: 'message', data: frame });
      else hostWorker(frame.host, threads, place);
    });
    worker.addEventListener('error', (ev) => {
      ev.preventDefault();
      const { message, filename, lineno } = ev as unknown as ErrorEvent;
      relay({ type: 'error', message, filename, lineno });
    });
    worker.addEventListener('messageerror', () => relay({ type: 'messageerror' }));
    worker.postMessage(
      {
        ...init,
        spec: { ...spec, hostControl: control.port2 },
      } satisfies WorkerInitMessage,
      [...request.transfer, control.port2],
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    init.spec.stdio.ipc.postMessage({ kind: 'control:peer-closing', reason } satisfies IpcFrame);
  }
}

/** The thread in its host's table: how the root reaches the processes the thread's realm hosts. */
export function admitHostedThread(
  table: WorkerProcessTable,
  creator: ProcessRecord,
  ...[context, control, end]: Parameters<AdmitHostedThread>
): () => void {
  const post = (frame: IpcFrame): boolean => {
    control.postMessage(frame);
    return true;
  };
  const { pid, ppid, upstreamAuthority, command, cwd } = creator;
  registerThreadOutput(getKernelDispatcher(), context, creator);
  const record: ProcessRecord = {
    pid,
    ppid,
    treeParentPid: pid,
    published: false,
    upstreamAuthority,
    physicalRoute: context,
    remoteListening: false,
    command,
    hostOwned: false,
    cwd,
    exitCode: null,
    signalCode: null,
    parentToChild: new EventEmitter(),
    handle: null,
    route: {
      emit: (event, ...args) => creator.handle?.emit(event, ...args) ?? false,
      controlKill: (target, signal, cascade) =>
        post({ kind: 'control:kill-tree', pid: target, signal, cascade }),
      controlSignal: (target, signal: SignalName) =>
        post({ kind: 'control:signal', signal, pid: target }),
    },
    abortController: new AbortController(),
    terminationRequested: false,
    terminate() {
      end();
      return true;
    },
    fail: () => false,
    peerFail: () => false,
  };
  table.admit(record);
  return () => {
    record.terminationRequested = true;
    table.retire(record, [record.parentToChild]);
  };
}
