import { retireEventEmitterListeners } from '@riftydev/io';
import { EventEmitter } from './events.ts';

type Listener = (...args: unknown[]) => unknown;

/** A thread's `parentPort`, in its own realm or in its parent's. */
export interface WorkerPort extends EventEmitter {
  onmessage: unknown;
  postMessage(msg: unknown, transferList?: unknown): void;
  ref(): unknown;
  unref(): unknown;
  start(): void;
  close(): void;
}

/** Node's port is an EventTarget: what an async listener rejects with is thrown, in every
 * `--unhandled-rejections` mode. */
function call(listener: Listener, port: WorkerPort | undefined, message: unknown): void {
  const result = Reflect.apply(listener, port, [message]) as { then?: unknown } | null | undefined;
  const then = result?.then;
  if (typeof then !== 'function') return;
  Reflect.apply(then, result, [
    undefined,
    (error: unknown) =>
      (globalThis.process as NodeJS.Process).nextTick(() => {
        throw error;
      }),
  ]);
}

export function createWorkerPort(
  postMessage: (msg: unknown, transferList: unknown) => void,
): WorkerPort {
  const port = new EventEmitter() as WorkerPort;
  port.onmessage = null;
  port.postMessage = (msg, transferList) => postMessage(msg, transferList);
  port.ref = () => port;
  port.unref = () => port;
  port.start = () => {};
  port.close = () => {
    retireEventEmitterListeners(port);
    port.onmessage = null;
  };
  return port;
}

export function deliverToPort(port: WorkerPort, msg: unknown): void {
  const listeners = () => port.rawListeners('message') as Listener[];
  // One taken off meanwhile is not called, as an EventTarget's.
  for (const listener of listeners()) if (listeners().includes(listener)) call(listener, port, msg);
  const handler = port.onmessage;
  if (typeof handler === 'function') call(handler as Listener, undefined, { data: msg });
}
