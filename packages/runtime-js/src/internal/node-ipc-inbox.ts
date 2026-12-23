import type { EventEmitter } from '@riftydev/io';

const ENTRY_SETTLED = Symbol.for('rifty.runtime-js.process-entry-settled.v1');

// Not the guest's: its fake timers must not stop the channel.
const hostSetTimeout = setTimeout.bind(globalThis);

/**
 * What the parent sent, for `process`. Node reads the pipe on loop turns only: messages sent before the
 * program could listen reach it, and the parent's disconnect comes behind them.
 *
 * Delivery waits for a MACROTASK after the first listener, not a microtask: that one delivered the
 * buffered `{__emnapi__:load}` frame in the gap between Rolldown's `wasi-worker.mjs` attaching
 * `parentPort.on('message')` (top) and setting `globalThis.onmessage` (last line).
 * TODO(backlog: runtime-js/ipc-backlog-flush-entry-resolution): that is robust only while the entry
 * body fits one macrotask; the Node-correct release is a kernel post-entry hook.
 */
export class NodeIpcInbox {
  readonly #process: EventEmitter;
  readonly #disconnect: () => void;
  readonly #waiting: unknown[] = [];
  /** The program has had no loop turn to listen in yet. */
  #early = true;
  #peerClosed = false;

  constructor(process: EventEmitter, disconnect: () => void) {
    this.#process = process;
    this.#disconnect = disconnect;
    const later = () => hostSetTimeout(() => this.#deliver(), 0);
    process.on('newListener', (event: unknown) => {
      if (event !== 'message' && event !== 'disconnect') return;
      if (this.#early || this.#waiting.length > 0) later();
    });
    Object.defineProperty(process, ENTRY_SETTLED, {
      value: () => {
        if (this.#early) later();
      },
    });
  }

  message(payload: unknown): void {
    if (this.#waiting.length > 0 || this.#process.listenerCount('message') === 0) {
      this.#waiting.push(payload);
    } else this.#process.emit('message', payload);
  }

  peerDisconnected(): void {
    this.#peerClosed = true;
    if (!this.#early) this.#deliver();
  }

  clear(): void {
    this.#waiting.length = 0;
  }

  #deliver(): void {
    this.#early = false;
    try {
      if (this.#process.listenerCount('message') === 0) return;
      while (this.#waiting.length > 0) this.#process.emit('message', this.#waiting.shift());
    } finally {
      if (this.#peerClosed) this.#disconnect();
    }
  }
}

/** The program's entry evaluated: a disconnect it does not listen for is due. */
export function settleNodeProcessEntry(process: object | undefined): void {
  if (process === undefined) return;
  const settle = Reflect.get(process, ENTRY_SETTLED);
  if (typeof settle === 'function') (settle as () => void)();
}
