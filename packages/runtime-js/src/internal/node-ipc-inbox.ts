import { asyncContext } from '@riftydev/io/internal';

const PROGRAM_STARTS = Symbol.for('rifty.runtime-js.process-program-starts.v1');

// Not the guest's: its fake timers must not stop the channel.
const hostSetTimeout = setTimeout.bind(globalThis);

/** The process at one end, as Node's `target`. */
interface IpcTarget {
  listenerCount(event: string): number;
  on(event: 'newListener', listener: (event: unknown) => void): unknown;
}

/**
 * What one end of a channel reads: Node's `setupChannel` (`internal/child_process`). Each message is a
 * `nextTick` of its own; one nobody listens for waits, and all that wait go out together on the tick
 * after a listener appears.
 */
export class NodeIpcInbox {
  readonly #target: IpcTarget;
  readonly #tick: (run: () => void) => void;
  /** `frame`: the async context of the listener that let a waiting message out. */
  readonly #emit: (message: unknown, frame?: object | null) => void;
  #pending: unknown[] = [];
  #closed = false;
  #peerClosed = false;
  /** Reads of a process whose program has not had a loop turn: Node reads the pipe on turns only. */
  #unread: (() => void)[] | null = null;

  constructor(
    target: IpcTarget,
    tick: (run: () => void) => void,
    emit: (message: unknown, frame?: object | null) => void,
  ) {
    this.#target = target;
    this.#tick = tick;
    this.#emit = emit;
    target.on('newListener', () => {
      const frame = asyncContext.c;
      tick(() => this.#flush(frame));
    });
  }

  /** `process`: hold the reads until the program starts, or listens (a raw port runs no program entry). */
  holdForProgram(): void {
    this.#unread = [];
    const firstTurn = (): void => {
      hostSetTimeout(() => {
        const reads = this.#unread ?? [];
        this.#unread = null;
        for (const read of reads) read();
      }, 0);
    };
    Object.defineProperty(this.#target, PROGRAM_STARTS, { value: firstTurn });
    this.#target.on('newListener', (event) => {
      if (this.#unread !== null && (event === 'message' || event === 'disconnect')) firstTurn();
    });
  }

  /** The other end closed: a write is Node's EPIPE at once, its `disconnect` waits its turn. */
  get peerClosed(): boolean {
    return this.#peerClosed;
  }

  message(message: unknown): void {
    this.#read(() => {
      if (this.#closed) return;
      this.#tick(() => {
        if (this.#target.listenerCount('message') > 0) this.#emit(message);
        else this.#pending.push(message);
      });
    });
  }

  peerDisconnected(disconnect: () => void): void {
    this.#peerClosed = true;
    // Node reads the end apart: the messages before it, and what their listeners queue, run first.
    this.#read(() => hostSetTimeout(disconnect, 0));
  }

  /** This end disconnected: what was not read or not listened for is lost. */
  close(): void {
    this.#closed = true;
  }

  #read(read: () => void): void {
    if (this.#unread === null) read();
    else this.#unread.push(read);
  }

  #flush(frame: object | null): void {
    if (this.#closed || this.#target.listenerCount('message') === 0) return;
    // As Node's: cleared after the last, so a throwing listener leaves them for the next one.
    for (const message of [...this.#pending]) this.#emit(message, frame);
    this.#pending = [];
  }
}

/** Called as the program's entry starts evaluating: its first loop turn is the next macrotask. */
export function startNodeProcessIpc(process: object | undefined): void {
  if (process === undefined) return;
  const starts = Reflect.get(process, PROGRAM_STARTS);
  if (typeof starts === 'function') (starts as () => void)();
}
