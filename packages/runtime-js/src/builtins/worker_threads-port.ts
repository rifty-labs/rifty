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

/** Node's port is an EventTarget: what an async listener rejects with is thrown, in every
 * `--unhandled-rejections` mode. */
function throwingEmitter(): EventEmitter {
  const emitter = new EventEmitter({ captureRejections: true });
  Object.defineProperty(emitter, EventEmitter.captureRejectionSymbol, {
    value: (error: unknown) => {
      throw error;
    },
  });
  return emitter;
}

export function createWorkerPort(
  postMessage: (msg: unknown, transferList: unknown) => void,
): WorkerPort {
  const port = throwingEmitter() as WorkerPort;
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
  if (typeof handler === 'function')
    throwingEmitter()
      .on('message', (event) => handler(event))
      .emit('message', { data: msg });
}
