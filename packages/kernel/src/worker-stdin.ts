import { NotImplementedError, type StdinState } from '@riftydev/io';

/** One physical child's bounded input pipe; SAB reads and notifications share it. */
export const WORKER_INPUT_CAPACITY = 64 * 1024;

/**
 * A writer's bytes copied into the pipe: its `done` runs once they are queued, and it may then reuse
 * them. Uint8Array's own `slice` (captured): a Buffer's `slice` is a view, as in Node.
 */
const typedSlice = Uint8Array.prototype.slice;
const reflectApply = Reflect.apply;
export const copyOf = (bytes: Uint8Array, start: number, end: number): Uint8Array =>
  reflectApply(typedSlice, bytes, [start, end]) as Uint8Array;

export function inputError(code: 'EBADF' | 'EPIPE'): Error & { code: string } {
  return Object.assign(new Error(`worker stdin: ${code}`), { code });
}

interface PendingWrite {
  readonly bytes: Uint8Array;
  offset: number;
  readonly done: (error?: Error | null) => void;
}
/**
 * The file behind the pipe (a terminal): read only for a reader's demand, at most `length` bytes.
 * `signal` aborted: the reader left, its bytes stay in the source. `null`: EOF for this read (a
 * terminal's `^D`); a source that ended answers every read so.
 */
export interface WorkerInputSource {
  read(signal: AbortSignal, length: number): Promise<Uint8Array | null>;
  /** Asked now, taking nothing: the source stays every reader's. */
  ready?(): StdinState | Promise<StdinState>;
  /** It is one (`/dev/null`), which a poll refuses: known without asking {@link ready}. */
  readonly file?: boolean;
}

/** Asked with its bytes, which the source's holder just gave: a file says so at once. */
export function isFile(source: WorkerInputSource): boolean {
  if (source.file !== undefined) return source.file;
  try {
    const state = source.ready?.();
    if (typeof state === 'object') state.catch(() => {});
    return state === 'file';
  } catch {
    return false; // The source's own trouble: its next read tells it.
  }
}

interface PendingRead {
  readonly length: number;
  readonly resolve: (bytes: Uint8Array) => void;
  readonly reject: (error: Error) => void;
}

export class WorkerInput {
  #chunks: (Uint8Array | undefined)[] = [];
  #head = 0;
  #offset = 0;
  #size = 0;
  #ended = false;
  /** The source's EOF, for one read: the next asks the source again (n_tty's `^D`). */
  #eof = false;
  #closed = false;
  #write: PendingWrite | null = null;
  #read: PendingRead | null = null;
  /** A polling reader found nothing and keeps reading (Node's readStart): its read length. */
  #want = 0;
  #source: WorkerInputSource | null = null;
  /** The source is a file, known from its first bytes on: no reader waits for its holder to say. */
  #file: boolean | undefined;
  #fail: (error: unknown) => void = () => {};
  /** The one source read in flight, and the length it asked. */
  #pull: AbortController | null = null;
  #pullLength = 0;

  /** Its Worker waits on its ring for a child that reads here instead. */
  #lent = false;

  constructor(private readonly notify: () => void) {}

  /** For the child its blocked Worker waits for; the returned call takes it back. */
  lend(): () => void {
    if (this.#closed || this.#read || this.#lent) throw inputError('EBADF');
    this.#lent = true;
    // Blocked, the Worker reads nothing; woken at the return, it asks again.
    this.#want = 0;
    this.#demand();
    return () => {
      if (!this.#lent) return;
      this.#lent = false;
      if (this.#closed) return;
      const read = this.#read;
      this.#read = null;
      read?.reject(inputError('EBADF'));
      this.#want = 0;
      this.#wake();
      this.#demand();
    };
  }

  /**
   * Bytes move from `source` only when a reader asks, never ahead (a tty keeps them until read).
   * The returned detach withdraws a read in flight: the source keeps its bytes for the next reader.
   */
  attach(source: WorkerInputSource, fail: (error: unknown) => void): () => void {
    if (this.#closed) throw inputError('EBADF');
    if (this.#source) throw new Error('worker stdin: second source');
    this.#source = source;
    this.#file = source.file;
    this.#fail = fail;
    this.#demand();
    return () => {
      if (this.#source !== source) return;
      this.#source = null;
      this.#pull?.abort();
    };
  }

  /** The polling reader stopped reading (readStop): no more bytes move for it. */
  unwant(): void {
    this.#want = 0;
    this.#demand();
  }

  write(bytes: Uint8Array, done: (error?: Error | null) => void): void {
    if (this.#closed || this.#ended) {
      done(inputError('EPIPE'));
      return;
    }
    if (this.#write !== null) throw new Error('worker stdin: concurrent writer');
    this.#write = { bytes, offset: 0, done };
    this.#fill();
    this.#wake();
  }

  end(): void {
    if (this.#closed || this.#ended) return;
    if (this.#write !== null) throw new Error('worker stdin: EOF before pending write settled');
    this.#ended = true;
    this.#wake();
  }

  /** `poll(2)`: what a read would find, here or at the source; no byte moves for the asking. */
  ready(): StdinState | Promise<StdinState> {
    if (this.#closed) throw inputError('EBADF');
    const source = this.#source;
    if (source && this.#file) return 'file';
    if (source && !source.ready)
      throw new NotImplementedError('worker stdin poll', 'this input does not say what it holds');
    const beyond = source?.ready?.() ?? 'none';
    return typeof beyond === 'string'
      ? this.#state(beyond)
      : beyond.then((state) => this.#state(state));
  }

  file(): boolean {
    return this.#file === true;
  }

  #state(beyond: StdinState): StdinState {
    if (this.#closed) throw inputError('EBADF');
    if (beyond === 'file') return beyond;
    if (this.#size > 0) return this.#ended ? 'last' : 'data';
    if (this.#ended) return 'end';
    return this.#eof ? 'data' : beyond;
  }

  read(length: number, wait: boolean): Uint8Array | null | Promise<Uint8Array> {
    if (!Number.isInteger(length) || length < 1 || length > WORKER_INPUT_CAPACITY) {
      throw new RangeError('worker stdin: invalid read length');
    }
    if (this.#closed) throw inputError('EBADF');
    if (this.#size > 0 || this.#ended || this.#eof) {
      this.#want = 0;
      return this.#take(length);
    }
    if (!wait) {
      this.#want = length;
      this.#demand();
      return null;
    }
    if (this.#read !== null) throw new Error('worker stdin: concurrent reader');
    // The guest thread blocks: its stream reads nothing until woken, when it asks again.
    this.#want = 0;
    const read = new Promise<Uint8Array>((resolve, reject) => {
      this.#read = { length, resolve, reject };
    });
    this.#demand();
    return read;
  }

  /** The blocked reader left before any byte came: the source keeps its bytes. */
  withdraw(): void {
    const read = this.#read;
    this.#read = null;
    read?.resolve(new Uint8Array());
    this.#demand();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#chunks.length = 0;
    this.#head = 0;
    this.#size = 0;
    const reader = this.#read;
    const writer = this.#write;
    this.#read = null;
    this.#write = null;
    this.#source = null;
    this.#pull?.abort();
    reader?.reject(inputError('EBADF'));
    writer?.done(inputError('EPIPE'));
  }

  /** One source read while a reader waits on an empty pipe; withdrawn when none does. */
  #demand(): void {
    const length = this.#read?.length ?? this.#want;
    if (this.#pull) {
      // Another length: withdrawn, asked again at its settle.
      if (length !== this.#pullLength || this.#closed) this.#pull.abort();
      return;
    }
    const source = this.#source;
    if (!source || length === 0 || this.#size > 0 || this.#ended || this.#eof) return;
    const pull = new AbortController();
    this.#pull = pull;
    this.#pullLength = length;
    let reading: Promise<Uint8Array | null>;
    try {
      reading = source.read(pull.signal, length);
    } catch (error) {
      reading = Promise.reject(error); // never into the reader's RPC
    }
    reading.then(
      (bytes) => {
        this.#pull = null;
        if (this.#closed) return;
        // Released before the withdrawal reached the source: read, as a Node stream's buffer.
        // More than asked (a `< file` source): queued as a write, copied up to the bound.
        if (bytes?.length) {
          if (this.#source === source) this.#file ??= isFile(source);
          this.#write = { bytes, offset: 0, done: () => {} };
          this.#fill();
          this.#wake();
        } else if (bytes === null && !pull.signal.aborted) {
          this.#eof = true;
          this.#wake();
        }
        this.#demand();
      },
      (error: unknown) => {
        this.#pull = null;
        if (this.#closed) return;
        // A withdrawn read's answer is not the reader's (a detach aborted it: the source may be another).
        if (pull.signal.aborted) return this.#demand();
        this.#source = null;
        this.#fail(error);
      },
    );
  }

  #fill(): void {
    const writer = this.#write;
    if (!writer) return;
    const length = Math.min(
      WORKER_INPUT_CAPACITY - this.#size,
      writer.bytes.length - writer.offset,
    );
    if (length > 0) {
      this.#chunks.push(copyOf(writer.bytes, writer.offset, writer.offset + length));
      writer.offset += length;
      this.#size += length;
    }
    if (writer.offset === writer.bytes.length) {
      this.#write = null;
      writer.done();
    }
  }

  /**
   * All that is there, up to `length`, as read(2) of a pipe. A terminal still gives a line a read:
   * its source is asked only while nothing is here.
   */
  #take(length: number): Uint8Array {
    if (this.#size === 0) {
      this.#eof = false;
      return new Uint8Array();
    }
    const bytes = new Uint8Array(Math.min(length, this.#size));
    let taken = 0;
    while (taken < bytes.length) {
      const chunk = this.#chunks[this.#head] as Uint8Array;
      const remaining = bytes.length - taken;
      const part =
        this.#offset === 0 && chunk.length <= remaining
          ? chunk
          : chunk.subarray(this.#offset, this.#offset + remaining);
      bytes.set(part, taken);
      taken += part.length;
      this.#offset += part.length;
      if (this.#offset < chunk.length) break;
      this.#chunks[this.#head++] = undefined;
      this.#offset = 0;
    }
    // Move at most one live slot per retired slot, even if refills keep the pipe full.
    if (this.#head === this.#chunks.length) {
      this.#chunks.length = 0;
      this.#head = 0;
    } else if (this.#head * 2 >= this.#chunks.length) {
      this.#chunks = this.#chunks.slice(this.#head);
      this.#head = 0;
    }
    this.#size -= taken;
    this.#fill();
    return bytes;
  }

  #wake(): void {
    if (this.#read && (this.#size > 0 || this.#ended || this.#eof)) {
      const reader = this.#read;
      this.#read = null;
      reader.resolve(this.#take(reader.length));
    }
    try {
      if (!this.#lent) this.notify();
    } catch {
      this.close();
    }
  }
}
