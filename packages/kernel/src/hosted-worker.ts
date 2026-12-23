/**
 * A `worker_threads` Worker hosted by the realm that serves its creator's ring: a nested Worker
 * neither starts nor gets a message while the realm that created it waits in `Atomics.wait`.
 * The creator builds the whole init (ring, ports, bootstrap) and hands it up over its own Worker
 * channel; the host constructs the Worker and serves the ring. Stdio and IPC stay direct.
 */

import { getKernelDispatcher } from './ipc/kernel-dispatcher.ts';
import { DEFAULT_PAYLOAD_CAPACITY, SabRing } from './ipc/sab-ring.ts';
import { kernelWorker } from './kernel-worker.ts';
import { type HostWorkerRequest, readKernelProcessSpec } from './shared-globals.ts';
import type { WorkerInitMessage } from './worker-entry.ts';
import { type WorkerLike, makeKernelWorker } from './worker-like.ts';
import { workerOutputAttestation } from './worker-stdio-drain.ts';

type Relayed =
  | { readonly type: 'message'; readonly data: unknown }
  | {
      readonly type: 'error';
      readonly message: string;
      readonly filename: string;
      readonly lineno: number;
    }
  | { readonly type: 'messageerror' };

/** The creator's side: a Worker-shaped handle; `null` where no host serves this realm. */
export function requestHostedWorker(): WorkerLike | null {
  const host = readKernelProcessSpec()?.hostWorker;
  if (host === undefined) return null;
  const { port1, port2 } = new MessageChannel();
  const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
  port1.onmessage = (ev) => {
    const frame = ev.data as Relayed;
    for (const listener of [...(listeners.get(frame.type) ?? [])])
      listener({ ...frame, preventDefault() {} } as unknown as MessageEvent);
  };
  return {
    postMessage(init, transfer = []) {
      host({ init, transfer, events: port2 });
    },
    terminate() {
      port1.postMessage('terminate');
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

/** The host's side, once per attested request. Returns the end of the Worker with its creator. */
export function hostWorker(request: HostWorkerRequest, ended: () => void): () => void {
  const { events } = request;
  const { spec } = request.init as WorkerInitMessage;
  const dispatcher = getKernelDispatcher();
  const ring = SabRing.attach(spec.syncRing, spec.payloadCapacity ?? DEFAULT_PAYLOAD_CAPACITY);
  const threads = new Set<() => void>();
  const worker = makeKernelWorker(kernelWorker.url as string | URL);
  let live = true;
  const end = (): void => {
    if (!live) return;
    live = false;
    for (const thread of [...threads]) thread();
    dispatcher.detach(ring);
    worker.terminate();
    ended();
  };
  dispatcher.attach(ring, { callerPid: spec.pid, canResume: () => live });
  const attestation = workerOutputAttestation(spec.outputState);
  worker.addEventListener('message', (ev) => {
    const frame = ev.data as { attestation?: unknown; host?: HostWorkerRequest } | null;
    if (frame?.attestation !== attestation) return;
    if (frame.host !== undefined) {
      const thread = hostWorker(frame.host, () => threads.delete(thread));
      threads.add(thread);
    } else events.postMessage({ type: 'message', data: frame } satisfies Relayed);
  });
  worker.addEventListener('error', (ev) => {
    ev.preventDefault();
    const { message, filename, lineno } = ev as unknown as ErrorEvent;
    events.postMessage({ type: 'error', message, filename, lineno } satisfies Relayed);
  });
  worker.addEventListener('messageerror', () => {
    events.postMessage({ type: 'messageerror' } satisfies Relayed);
  });
  events.onmessage = end;
  worker.postMessage(request.init, request.transfer);
  return end;
}
