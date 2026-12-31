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
  const { removeListener } = port;
  for (const key of ['off', 'removeListener'] as const)
    Object.defineProperty(port, key, {
      __proto__: null,
      configurable: true,
      writable: true,
      value: (event: string, listener: Listener) => {
        if (event === 'message') takenOff?.add(listener);
        return Reflect.apply(removeListener, port, [event, listener]);
      },
    } as PropertyDescriptor);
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

/** The listeners taken off by name while a message is told. */
let takenOff: Set<unknown> | null = null;

export function deliverToPort(port: WorkerPort, msg: unknown): void {
  const before = takenOff;
  const off = new Set<unknown>();
  takenOff = off;
  try {
    // An EventTarget's: one taken off meanwhile is not called; closed or emptied, the port tells the rest.
    for (const listener of port.rawListeners('message') as Listener[])
      if (!off.has(listener) && !off.has((listener as { listener?: unknown }).listener))
        call(listener, port, msg);
  } finally {
    takenOff = before;
  }
  const handler = port.onmessage;
  if (typeof handler === 'function') call(handler as Listener, undefined, { data: msg });
}
