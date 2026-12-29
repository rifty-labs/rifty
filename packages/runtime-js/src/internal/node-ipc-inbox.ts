import { queueIoCompletion } from '../builtins/timers.ts';

const PROGRAM_STARTS = Symbol.for('rifty.runtime-js.process-program-starts.v1');

// Not the guest's: its fake timers must not stop the channel.
export const hostSetTimeout = globalThis.setTimeout.bind(globalThis);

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
  /** `waited`: on a listener's tick, in its async context; else in the channel's. */
  readonly #emit: (message: unknown, waited: boolean) => void;
  #pending: unknown[] = [];
  #closed = false;
  #peerClosed = false;
  /** Reads of a process whose program has not had a loop turn: Node reads the pipe on turns only. */
  #unread: (() => void)[] | null = null;

  constructor(
    target: IpcTarget,
    tick: (run: () => void) => void,
    emit: (message: unknown, waited: boolean) => void,
  ) {
    this.#target = target;
    this.#tick = tick;
    this.#emit = emit;
    target.on('newListener', () => tick(() => this.#flush()));
  }

  /** `process`: hold the reads until the program starts, or listens (a raw port runs no program entry). */
  holdForProgram(): void {
    this.#unread = [];
    const release = (): void => {
      const reads = this.#unread ?? [];
      this.#unread = null;
      for (const read of reads) read();
    };
    const firstTurn = (now?: boolean): void => {
      if (now) release();
      else hostSetTimeout(release, 0);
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
        if (this.#target.listenerCount('message') > 0) this.#emit(message, false);
        else this.#pending.push(message);
      });
    });
  }

  /** `now`: no program runs yet, only the ticks before it (a preload's listeners) come first. */
  peerDisconnected(disconnect: () => void, now?: boolean): void {
    this.#peerClosed = true;
    // Node reads the end apart: the messages before it, and what their listeners queue, run first.
    this.#read(() =>
      this.#tick(() => (now ? queueIoCompletion(disconnect) : hostSetTimeout(disconnect, 0))),
    );
  }

  /** This end disconnected: what was not read or not listened for is lost. */
  close(): void {
    this.#closed = true;
  }

  #read(read: () => void): void {
    if (this.#unread === null) read();
    else this.#unread.push(read);
  }

  #flush(): void {
    if (this.#closed || this.#target.listenerCount('message') === 0) return;
    // As Node's: cleared after the last, so a throwing listener leaves them for the next one.
    for (const message of [...this.#pending]) this.#emit(message, true);
    this.#pending = [];
  }
}

/**
 * Called as the program's entry starts evaluating: its first loop turn is the next macrotask, or `now`
 * for one that is still to be read from fd 0.
 */
export function startNodeProcessIpc(process: object | undefined, now?: boolean): void {
  if (process === undefined) return;
  const starts = Reflect.get(process, PROGRAM_STARTS);
  if (typeof starts === 'function') (starts as (now?: boolean) => void)(now);
}
