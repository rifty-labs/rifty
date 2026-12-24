/** One physical child's bounded input pipe; SAB reads and notifications share it. */
export const WORKER_INPUT_CAPACITY = 64 * 1024;

/**
 * A writer's bytes copied into the pipe: its `done` runs once they are queued, and it may then reuse
 * them. Uint8Array's own `slice` (captured): a Buffer's `slice` is a view, as in Node.
 */
const typedSlice = Uint8Array.prototype.slice;
const reflectApply = Reflect.apply;
const copyOf = (bytes: Uint8Array, start: number, end: number): Uint8Array =>
  reflectApply(typedSlice, bytes, [start, end]) as Uint8Array;

function inputError(code: 'EBADF' | 'EPIPE'): Error & { code: string } {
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
  /** Bytes it answered that the reader left unread (a poll moved them): its next read's first. */
  giveBack?(bytes: Uint8Array): void;
}

interface PendingRead {
  readonly length: number;
  readonly keep: boolean;
  readonly resolve: (bytes: Uint8Array) => void;
  readonly reject: (error: Error) => void;
}

export class WorkerInput {
  readonly #chunks: Uint8Array[] = [];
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
  #fail: (error: unknown) => void = () => {};
  /** The one source read in flight, and the length it asked. */
  #pull: AbortController | null = null;
  #pullLength = 0;

  readonly #borrowers: { notify(): void }[] = [];

  constructor(private readonly notify: () => void) {}

  /** The lender is blocked on its ring. Only the innermost descriptor can have a read in flight. */
  lend(notify: () => void): () => void {
    if (this.#closed || this.#read) throw inputError('EBADF');
    const loan = { notify };
    this.#borrowers.push(loan);
    // Blocked, the lender reads nothing; woken at the return, it asks again.
    this.#want = 0;
    this.#demand();
    return () => {
      // An intermediate lender can die before a descendant finishes its output cut.
      const index = this.#borrowers.indexOf(loan);
      if (index < 0) return;
      this.#borrowers.splice(index, 1);
      if (this.#closed || index !== this.#borrowers.length) return;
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
    this.#fail = fail;
    this.#demand();
    return () => {
      if (this.#source === source) this.#leave();
    };
  }

  /** The source keeps what no reader took: the shared fd's next reader finds it there. */
  #leave(): void {
    const source = this.#source;
    this.#source = null;
    this.#pull?.abort();
    if (!source?.giveBack) return;
    const left: Uint8Array[] = [];
    while (this.#size > 0) left.push(this.#take(WORKER_INPUT_CAPACITY));
    for (const bytes of left.reverse()) source.giveBack(bytes);
  }

  /** Before everything queued here. */
  giveBack(bytes: Uint8Array): void {
    if (this.#closed || bytes.length === 0) return;
    const first = this.#chunks[0];
    if (first) this.#chunks[0] = first.subarray(this.#offset);
    this.#offset = 0;
    this.#chunks.unshift(copyOf(bytes, 0, bytes.length));
    this.#size += bytes.length;
    this.#wake();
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

  /** `keep`: the answer stays for the next read (`poll(2)`). */
  read(length: number, wait: boolean, keep = false): Uint8Array | null | Promise<Uint8Array> {
    if (!Number.isInteger(length) || length < 1 || length > WORKER_INPUT_CAPACITY) {
      throw new RangeError('worker stdin: invalid read length');
    }
    if (this.#closed) throw inputError('EBADF');
    if (this.#size > 0 || this.#ended || this.#eof) {
      this.#want = 0;
      return this.#take(length, keep);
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
      this.#read = { length, keep, resolve, reject };
    });
    this.#demand();
    return read;
  }

  close(): void {
    if (this.#closed) return;
    this.#leave();
    this.#closed = true;
    this.#chunks.length = 0;
    this.#size = 0;
    const reader = this.#read;
    const writer = this.#write;
    this.#read = null;
    this.#write = null;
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
        if (bytes?.length && this.#source !== source && source.giveBack) {
          source.giveBack(bytes);
          return this.#demand();
        }
        if (this.#closed) return;
        // Released before the withdrawal reached the source: read, as a Node stream's buffer.
        // More than asked (a `< file` source): queued as a write, copied up to the bound.
        if (bytes?.length) {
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

  #take(length: number, keep = false): Uint8Array {
    const chunk = this.#chunks[0];
    if (!chunk) {
      if (!keep) this.#eof = false;
      return new Uint8Array();
    }
    const count = Math.min(length, chunk.length - this.#offset);
    const bytes = new Uint8Array(chunk.subarray(this.#offset, this.#offset + count));
    if (keep) return bytes;
    this.#offset += count;
    this.#size -= count;
    if (this.#offset === chunk.length) {
      this.#chunks.shift();
      this.#offset = 0;
    }
    this.#fill();
    return bytes;
  }

  #wake(): void {
    if (this.#read && (this.#size > 0 || this.#ended || this.#eof)) {
      const reader = this.#read;
      this.#read = null;
      reader.resolve(this.#take(reader.length, reader.keep));
    }
    try {
      (this.#borrowers.at(-1)?.notify ?? this.notify)();
    } catch {
      this.close();
    }
  }
}
