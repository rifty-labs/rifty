import { retireEventEmitterListeners } from '@riftydev/io';
import { EventEmitter } from './events.ts';

/** A thread's `parentPort`, in its own realm or in its parent's. */
export interface WorkerPort extends EventEmitter {
  onmessage: unknown;
  postMessage(msg: unknown, transferList?: unknown): void;
  ref(): unknown;
  unref(): unknown;
  start(): void;
  close(): void;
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
  port.emit('message', msg);
  const handler = port.onmessage;
  if (typeof handler === 'function') handler({ data: msg });
}
