import {
  Buffer,
  type StdinState,
  deferPool,
  deferTask,
  ownTarget,
  sleepSync,
  unpooledCopy,
} from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';
import type { KernelStdioInputReader, TtyMode } from '@riftydev/kernel';
import { assertGuestAlive, atGuestDeath } from '@riftydev/kernel/internal';
import { NotImplementedError } from '@riftydev/vfs/internal';
import { ref as refEventLoop, unref as unrefEventLoop } from '../internal/event-loop-keepalive.ts';
import { EventEmitter } from './events.ts';
import { INHERIT_STDIN, type InheritedStdin } from './process-stdin-inherit.ts';
import { STDIN_FD, type StdinFdSource, terminalInputWriter } from './stdio-fd-source.ts';
import { queueIoCompletion } from './timers.ts';
import {
  TTY_FDS,
  TTY_MODE,
  TTY_REF,
  type TtyModePost,
  setRawMode,
  setTtyScreen,
  ttyClasses,
} from './tty-classes.ts';

// The Worker bootstrap and the node entry can be different bundle copies.
const HANDLE = Symbol.for('rifty.runtime-js.stdin-handle.v1');
interface InputHandle {
  reading: boolean;
  /** `ref()`/`unref()`: whether stream reading holds the event loop (an `fs.read(0)` always does). */
  hold(held: boolean): void;
  sink?: (chunk: string | Uint8Array | null, error?: Error) => void;
  readStart(): void;
  readStop(): void;
  close(): void;
}

export interface NodeStdin extends EventEmitter {
  isTTY: boolean;
  fd: number;
  /** The installed stream's; the bare emitter before it has none. */
  readonly readableEnded?: boolean;
  setEncoding(encoding?: string | null): NodeStdin;
  resume(): NodeStdin;
  pause(): NodeStdin;
  read(size?: number): never;
  pipe(destination: unknown): never;
  /** Only on a TTY stdin, as Node's `tty.ReadStream` (ADR-0619). */
  setRawMode?(enabled: boolean): NodeStdin;
  isRaw?: boolean;
  [TTY_MODE]?: TtyModePost;
  [Symbol.asyncIterator](): never;
}

type StdinListener = (...args: unknown[]) => void;
const MAX_PULL = 64 * 1024;
/** `waitSync` asks again this often: a look at another process's input has no wake-up. */
const WAIT_STEP_MS = 5;
const fromStore = Buffer.from;
/** The machine's: a program may put a clock of its own over `performance`'s later. */
const now = performance.now.bind(performance);

function throwStdinGap(feature: string): never {
  throw new NotImplementedError(feature);
}

/** Runtime-owned loud boundary shared by every spec-seeded and host process. */
class NodeStdinEmitter extends EventEmitter implements NodeStdin {
  readonly #onDataListener: () => void;

  declare isTTY: boolean;
  declare fd: number;
  declare setEncoding: NodeStdin['setEncoding'];
  declare resume: NodeStdin['resume'];
  declare pause: NodeStdin['pause'];

  constructor(onDataListener: () => void) {
    super();
    this.#onDataListener = onDataListener;
  }

  override addListener(event: string | symbol, listener: StdinListener): this {
    if (event === 'readable') throwStdinGap('process.stdin.readable');
    const result = super.addListener(event, listener);
    if (event === 'data') this.#onDataListener();
    return result;
  }

  override prependListener(event: string | symbol, listener: StdinListener): this {
    if (event === 'readable') throwStdinGap('process.stdin.readable');
    const result = super.prependListener(event, listener);
    if (event === 'data') this.#onDataListener();
    return result;
  }

  read(): never {
    return throwStdinGap('process.stdin.read');
  }

  pipe(): never {
    return throwStdinGap('process.stdin.pipe');
  }

  [Symbol.asyncIterator](): never {
    return throwStdinGap('process.stdin[Symbol.asyncIterator]');
  }
}
// Node's stdin is a Readable: `on === addListener`, one override for both names.
Object.defineProperty(NodeStdinEmitter.prototype, 'on', {
  configurable: true,
  writable: true,
  value: NodeStdinEmitter.prototype.addListener,
});

/**
 * Build a `process.stdin` Readable-ish EventEmitter fed by either a kernel
 * stdin MessagePort (spec child) or the host bridge (`writeProcessStdin`, REPL).
 * Returns the stdin + a `push(data)` the host source calls. Pre-listener
 * buffering + utf8 stream-decoding match Node's encoding semantics.
 */
export function makeStdinReader(
  port?: MessagePort,
  isTTY = false,
  input?: KernelStdioInputReader,
  command?: { read(length: number): Promise<Uint8Array | null>; isFile?(): boolean },
): {
  stdin: NodeStdin;
  push(data: string | Uint8Array): void;
  end(): void;
} {
  let encoding: string | null = null;
  const pending: Array<string | Uint8Array> = [];
  const utf8Decoder = () => new TextDecoder('utf-8', { ignoreBOM: true }); // Node keeps BOM
  let decoder = utf8Decoder();
  let cancel: (() => void) | undefined;
  const handle: InputHandle = {
    reading: false,
    hold(held) {
      referenced = held;
      syncKeepalive();
    },
    readStart() {
      this.reading = true;
      syncKeepalive();
      schedule();
    },
    readStop() {
      this.reading = false;
      cancel?.();
      cancel = undefined;
      syncKeepalive();
      syncDemand();
      if (reads.length) deferTask(pump);
    },
    close() {
      this.readStop();
      this.sink = undefined;
    },
  };
  function schedule() {
    if (cancel || closed || !handle.reading) return;
    cancel = queueIoCompletion(() => {
      cancel = undefined;
      pump(true);
    });
  }
  // Only the bare emitter used before runtime installation owns pause state.
  let explicitlyPaused = false;
  let eofReceived = false;
  let endEmitted = false;
  let keepaliveHeld = false;
  let referenced = true;
  let pulling = false;
  let closed = false;
  /** The kernel input holds this process's read demand: no input moves to a reader that stopped. */
  let wanting = false;
  /** Descriptor reads in arrival order: this process's `fs.read(0)` (held), an inheriting child's (not). */
  const reads: Array<{
    length: number;
    held: boolean;
    callback: (error: Error | null, bytes?: Uint8Array) => void;
  }> = [];
  const badFd = () => Object.assign(new Error('bad file descriptor'), { code: 'EBADF' });
  // `ref()`/`unref()` move the stream's hold only; a waiting `fs.read(0)` holds until its callback.
  const demanded = (): boolean =>
    reads.some((read) => read.held) || (referenced && (pulling || handle.reading));
  const syncKeepalive = (): void => {
    const shouldHold = !closed && (pulling || (port !== undefined && !eofReceived)) && demanded();
    if (shouldHold === keepaliveHeld) return;
    keepaliveHeld = shouldHold;
    if (shouldHold) refEventLoop();
    else unrefEventLoop();
  };
  const syncDemand = (): void => {
    if (!wanting || closed || handle.reading || reads.length > 0) return;
    wanting = false;
    input?.unwant();
  };
  const stdin = new NodeStdinEmitter(() => {
    if (explicitlyPaused) return;
    handle.reading = true;
    syncKeepalive();
    deferTask(pump);
  });

  const normalize = (data: string | Uint8Array): string | Uint8Array | null => {
    if (typeof data === 'string') return data;
    if (encoding && /^utf-?8$/iu.test(encoding)) {
      const text = decoder.decode(data, { stream: true });
      return text.length === 0 ? null : text;
    }
    // Node's stdin chunk is native: never the pool.
    return unpooledCopy(data);
  };
  function take(length: number): Uint8Array {
    const chunk = pending.shift();
    if (chunk === undefined) return new Uint8Array();
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
    const count = Math.min(length, bytes.length);
    if (count < bytes.length) pending.unshift(bytes.subarray(count));
    return new Uint8Array(bytes.subarray(0, count));
  }
  const isFile = (): boolean => (command?.isFile?.() || input?.file()) === true;
  function deliver(chunk: string | Uint8Array | null): void {
    try {
      handle.sink!(chunk);
    } catch (error) {
      // A file needs another explicit read after a throw. Pipes and terminals keep flowing.
      if (!closed && isFile()) handle.readStop();
      throw error;
    } finally {
      schedule();
    }
  }
  function flush(turn = false): boolean {
    while (reads.length > 0 && (pending.length > 0 || eofReceived)) {
      const request = reads.shift()!;
      const bytes = take(request.length);
      // A child's read is this realm's work: a program dead of a signal has no turns.
      if (request.held) deferPool(() => request.callback(null, bytes));
      else request.callback(null, bytes);
    }
    syncKeepalive();
    while (handle.reading && pending.length > 0) {
      if (handle.reading && handle.sink && !turn) {
        schedule();
        return true;
      }
      const data = pending.shift();
      if (data === undefined) continue;
      const chunk = normalize(data);
      if (handle.sink) {
        deliver(chunk);
        return true;
      }
      if (chunk !== null) stdin.emit('data', chunk);
    }
    if (!handle.reading || pending.length > 0 || !eofReceived || endEmitted) return false;
    if (handle.sink) {
      if (!turn) schedule();
      else {
        handle.readStop();
        endEmitted = true;
        handle.sink(null);
      }
      return true;
    }
    if (encoding && /^utf-?8$/iu.test(encoding)) {
      const tail = decoder.decode();
      if (tail.length > 0) stdin.emit('data', tail);
    }
    endEmitted = true;
    stdin.emit('end');
    return true;
  }
  // The SDK shell has an async source. Descriptor and stream reads consume
  // the same pending bytes, including the suffix of a short descriptor read.
  async function pullCommand(source: NonNullable<typeof command>): Promise<void> {
    pulling = true;
    syncKeepalive();
    try {
      const bytes = await source.read(reads[0]?.length ?? MAX_PULL);
      if (closed) return;
      if (bytes === null) end();
      else pending.push(bytes);
    } catch (error) {
      if (closed) return;
      closed = true;
      const failure = error instanceof Error ? error : new Error(String(error));
      for (const request of reads.splice(0)) deferPool(() => request.callback(failure));
      if (handle.sink) queueIoCompletion(() => handle.sink?.(null, failure));
      else if (handle.reading) stdin.emit('error', failure);
    } finally {
      pulling = false;
      syncKeepalive();
    }
    pump();
  }
  function pump(turn = false): void {
    if (flush(turn) || closed || eofReceived || pulling) return;
    while (handle.reading || reads.length > 0) {
      // A sync child can borrow fd 0. Leave bytes there until the read turn.
      if (!turn && handle.sink && handle.reading && !reads.length) {
        schedule();
        return;
      }
      if (command) {
        void pullCommand(command);
        return;
      }
      if (!input) return;
      // A descriptor read must leave its tail in the shared pipe for other processes.
      const bytes = input.read(Math.min(reads[0]?.length ?? MAX_PULL, MAX_PULL), false);
      wanting = bytes === null;
      if (bytes === null) break;
      // A pipe's EOF is its end. A terminal's (^D) is one read's: a waiting fs.read(0) takes it
      // alone (a flowing stream reads on); with none, it ends the stream.
      if (bytes.length === 0 && (!isTTY || reads.length === 0)) {
        end(turn);
        break;
      }
      // decodeReply gives this read a fresh store containing only the payload.
      if (turn && handle.sink && handle.reading && !reads.length) {
        deliver(fromStore(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        return;
      }
      pending.push(bytes);
      if (flush(turn)) return;
    }
  }
  const push = (data: string | Uint8Array): void => {
    if (closed || eofReceived) return;
    pending.push(data);
    flush();
  };
  const end = (turn = false): void => {
    if (closed || eofReceived) return;
    eofReceived = true;
    syncKeepalive();
    flush(turn);
  };

  Object.defineProperty(stdin, HANDLE, { value: handle });
  shapeStdinTty(stdin, isTTY);
  Object.assign(stdin, {
    fd: 0,
    setEncoding(next: string | null) {
      const requested = next ?? 'utf8';
      if (!/^utf-?8$/iu.test(requested)) {
        throw new NotImplementedError(`process.stdin.setEncoding('${requested}')`);
      }
      if (encoding === 'utf8') return stdin;
      encoding = 'utf8';
      decoder = utf8Decoder();
      return stdin;
    },
    resume() {
      explicitlyPaused = false;
      handle.reading = true;
      syncKeepalive();
      pump();
      return stdin;
    },
    pause() {
      explicitlyPaused = true;
      handle.reading = false;
      syncKeepalive();
      syncDemand();
      return stdin;
    },
  });
  /** What a read would find: bytes this process holds, else its input's; nothing moves. */
  const ready = (ms = 0): StdinState => {
    const beyond = input?.ready(ms) ?? 'none';
    if (pending.length > 0 && beyond !== 'file') return 'data';
    return beyond === 'none' && eofReceived ? 'end' : beyond;
  };
  const inherit: InheritedStdin = {
    read: (signal, length) =>
      new Promise((resolve, reject) => {
        if (closed) return reject(badFd());
        if (signal.aborted) return resolve(null);
        const request = {
          length: Math.min(length, MAX_PULL),
          held: false,
          callback(error: Error | null, bytes?: Uint8Array) {
            signal.removeEventListener('abort', withdraw);
            // Zero-length: EOF for this read — a terminal's ^D, or every read once fd 0 ended.
            if (error) reject(error);
            else resolve(bytes?.length ? bytes : null);
          },
        };
        // Withdrawn before served: the bytes stay here or in the kernel input for the next reader.
        const withdraw = (): void => {
          const index = reads.indexOf(request);
          if (index < 0) return;
          reads.splice(index, 1);
          syncDemand();
          // The kernel demand follows the next reader's length (a read, the stream), never the
          // leaver's: withdrawn now, asked again now (a read) or at the stream's I/O turn.
          if (index === 0 && wanting) {
            wanting = false;
            input?.unwant();
            pump();
          }
          resolve(null);
        };
        signal.addEventListener('abort', withdraw, { once: true });
        reads.push(request);
        pump();
      }),
    // Closed: the child's input ends (declared, ADR-0619).
    ready: () => (closed ? 'end' : isFile() ? 'file' : ready()),
  };
  Object.defineProperty(stdin, INHERIT_STDIN, { value: inherit });
  // What a program dead of a signal has not read is the next reader's; a child on its fd 0 reads on.
  if (input)
    atGuestDeath(() => {
      const inherited = reads.filter((read) => !read.held);
      reads.splice(0, reads.length, ...inherited);
      if (!wanting) return;
      // The demand was made at the dead reader's length.
      wanting = false;
      input?.unwant();
      pump();
    });
  /** A poll left fd 0 non-blocking, as uvwasi's does (`uv_poll_init`): a read that would wait fails. */
  let polled = false;
  const wouldBlock = (): Error | null =>
    // The definite answer, however long its holder is busy: a poll may just have found input.
    polled && input && ready(Number.POSITIVE_INFINITY) === 'none'
      ? Object.assign(new Error('EAGAIN: resource temporarily unavailable, read'), {
          errno: -11,
          code: 'EAGAIN',
          syscall: 'read',
        })
      : null;
  const fd: StdinFdSource = {
    isFile,
    get closed() {
      return closed;
    },
    get awaited() {
      return !closed && !eofReceived && demanded();
    },
    readSync(length) {
      if (closed) throw badFd();
      if (length === 0) return new Uint8Array();
      if (pending.length > 0) return take(length);
      if (eofReceived) return new Uint8Array();
      if (!input)
        throw new NotImplementedError(
          'fs.readSync.stdin',
          'synchronous input requires kernel pull stdin',
        );
      const empty = wouldBlock();
      if (empty) throw empty;
      const bytes = input.read(Math.min(length, MAX_PULL), true);
      if (bytes === null) throw new Error('blocking stdin read returned no result');
      wanting = false;
      // A terminal's EOF answers this read only (Node: the next readSync(0) reads on).
      if (bytes.length === 0 && !isTTY) end();
      return bytes;
    },
    waitSync(ms) {
      if (closed) throw badFd();
      polled = true;
      const until = now() + ms;
      for (;;) {
        const state = ready(Math.max(until - now(), 0));
        if (state !== 'none') return state;
        // Only the kernel's input moves while this thread waits.
        if (!input) return 'end';
        const left = until - now();
        if (left <= 0) return state;
        sleepSync(Math.min(left, WAIT_STEP_MS));
        // A key may have ended this program: its realm then relays its children's output and end.
        assertGuestAlive();
      }
    },
    read(length, callback) {
      if (closed) {
        deferPool(() => callback(badFd()));
        return;
      }
      const empty = length > 0 ? wouldBlock() : null;
      if (length === 0 || empty) {
        deferPool(() => callback(empty, empty ? undefined : new Uint8Array()));
        return;
      }
      reads.push({ length, held: true, callback });
      syncKeepalive();
      pump();
    },
    close() {
      if (closed) throw badFd();
      closed = true;
      handle.readStop();
      input?.close();
      port?.close();
      pending.length = 0;
      for (const request of reads.splice(0)) deferPool(() => request.callback(badFd()));
      syncKeepalive();
    },
  };
  Object.defineProperty(stdin, STDIN_FD, { value: fd });
  if (port) {
    ownTarget(port).onmessage = (ev: MessageEvent): void => {
      const data = ev.data;
      if (typeof data === 'string' || data instanceof Uint8Array) push(data);
      else if (isStdinEofFrame(data)) end();
      else if (data?.kind === 'stdin:ready') pump();
    };
    port.start();
  }
  return { stdin, push, end };
}

function isStdinEofFrame(value: unknown): value is { readonly kind: 'stdin:eof' } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { readonly kind?: unknown }).kind === 'stdin:eof'
  );
}

/** The fd and inherited reader stay on the transport. The public stream owns decoding and demand. */
export function installInputStream(
  process: object,
  Duplex: typeof import('@riftydev/io').Duplex,
): void {
  const target = process as { stdin?: NodeStdin; nextTick(fn: () => void): void };
  const source = target.stdin;
  const handle = (source as { [HANDLE]?: InputHandle } | undefined)?.[HANDLE];
  if (!source || !handle) return;
  const input = new Duplex({
    // Writable once shaped a TTY (`shapeStdinTty`); Node's net.Socket ends it after EOF.
    writable: false,
    allowHalfOpen: false,
    read() {
      if (!handle.reading) handle.readStart();
    },
    write(chunk: Uint8Array, _encoding: string, done: (error?: Error | null) => void) {
      assertGuestAlive();
      try {
        const terminal = terminalInputWriter(target);
        if (!terminal) throw new NotImplementedError('process.stdin.write', 'stdin is not a TTY');
        terminal.write(chunk);
      } catch (error) {
        done(error as Error);
        return;
      }
      done();
    },
    destroy(error: Error | null, done: (err: Error | null) => void) {
      handle.close();
      done(error);
    },
  } as ConstructorParameters<typeof Duplex>[0]);
  let delivering = false;
  // In no request's async context, whoever resumes it: the process made it.
  handle.sink = bindFrame<NonNullable<InputHandle['sink']>>((chunk, error) => {
    if (error) input.destroy(error);
    else if (chunk === null) {
      input.push(null);
      input.read(0);
    } else {
      delivering = true;
      try {
        if (!input.push(chunk)) handle.readStop();
      } finally {
        delivering = false;
      }
    }
  });
  stopStdinOnPause(
    input,
    target.nextTick,
    () => handle.reading,
    () => handle.readStop(),
    () => delivering,
  );
  Object.defineProperty(input, TTY_REF, { value: (held: boolean) => handle.hold(held) });
  for (const key of [STDIN_FD, INHERIT_STDIN, TTY_MODE, 'fd'] as const) {
    Object.defineProperty(input, key, {
      configurable: true,
      writable: true,
      value: Reflect.get(source, key),
    });
  }
  Object.defineProperty(input, TTY_STREAMS, { value: ttyClasses(Duplex) });
  shapeStdinTty(input as unknown as NodeStdin, source.isTTY === true);
  target.stdin = input as unknown as NodeStdin;
}

interface WritableShape {
  writable: boolean | undefined;
  ending: boolean;
  ended: boolean;
  finished: boolean;
  readonly destroyed: boolean;
  readonly finalCalled: boolean;
  readonly length: number;
}

/** Registered: the installing and the shaping runtime copy may differ. */
const TTY_STREAMS = Symbol.for('rifty.runtime-js.tty-streams.v1');

/**
 * Node's stdin identity: a TTY is a `tty.ReadStream` (own `isRaw`, zero
 * high-water mark, `setRawMode`); anything else has no raw mode at all.
 */
export function shapeStdinTty(stdin: NodeStdin, isTTY: boolean): void {
  const installed = stdin as NodeStdin & {
    [TTY_STREAMS]?: ReturnType<typeof ttyClasses>;
    _readableState?: { highWaterMark: number };
    _writableState?: WritableShape;
  };
  // Node: a TTY's handle is read-write, a pipe's read-only. Late bootstrap reshapes an unused side.
  const side = installed._writableState;
  if (side && !side.destroyed && !side.finalCalled && side.length === 0) {
    if ((side.writable === false) === isTTY) {
      side.writable = isTTY ? undefined : false;
      side.ending = side.ended = side.finished = !isTTY;
    }
  }
  const classes = installed[TTY_STREAMS];
  const own = (key: string, value: unknown) =>
    Object.defineProperty(stdin, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  own('isTTY', isTTY);
  Reflect.deleteProperty(stdin, 'setRawMode');
  if (!isTTY) {
    Reflect.deleteProperty(stdin, 'isRaw');
    const proto = classes?.ReadStream.prototype;
    if (proto && Object.getPrototypeOf(stdin) === proto) {
      Object.setPrototypeOf(stdin, Object.getPrototypeOf(proto));
    }
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(stdin, 'isRaw')) own('isRaw', false);
  if (!classes) {
    // The bare emitter before stream installation.
    Object.defineProperty(stdin, 'setRawMode', { value: setRawMode, configurable: true });
    return;
  }
  Object.setPrototypeOf(stdin, classes.ReadStream.prototype);
  if (installed._readableState) installed._readableState.highWaterMark = 0;
}

/**
 * Which of fds 0–2 are the terminal (`tty.isatty`); `post` sends this process's mode events,
 * the first its start on the terminal (Node saves the mode its exit restores).
 */
export function markTty(
  proc: { readonly stdin: NodeStdin },
  terminal: {
    stdinIsTTY: boolean;
    stdoutIsTTY: boolean;
    stderrIsTTY: boolean;
    rawModeRefused?: boolean;
    startAtExec?: boolean;
    cols: number;
    rows: number;
  },
  post?: (frame: { kind: 'control:tty-mode'; raw: TtyMode; pid?: number }) => void,
): void {
  const fds = [terminal.stdinIsTTY, terminal.stdoutIsTTY, terminal.stderrIsTTY];
  Object.defineProperty(proc, TTY_FDS, { value: fds, configurable: true });
  setTtyScreen(proc, terminal.cols, terminal.rows);
  const send: TtyModePost | undefined =
    post &&
    ((raw, pid) => post({ kind: 'control:tty-mode', raw, ...(pid === undefined ? {} : { pid }) }));
  const mode = terminal.rawModeRefused ? refuseRawMode : send;
  if (!mode) return;
  // On the process too: a spawn takes it there, never through a guest's stdin getter.
  for (const owner of [proc, proc.stdin])
    Object.defineProperty(owner, TTY_MODE, { value: mode, configurable: true });
  if (fds.some(Boolean) && !terminal.startAtExec) mode('start');
}

/** A sh process `exec`ing node: node's start mode, the one its exit restores (dash posts none). */
export function startTtyMode(proc: object): void {
  const tty = proc as { [TTY_FDS]?: boolean[]; [TTY_MODE]?: TtyModePost };
  if (tty[TTY_FDS]?.some(Boolean)) tty[TTY_MODE]?.('start');
}

// The Worker bootstrap and the node entry can be different bundle copies.
const REFUSAL = Symbol.for('rifty.runtime-js.tty-mode-refused.v1');

/** A spawnSync child's mode channel; its descendants on the terminal inherit the refusal. */
export function refuseRawMode(mode: TtyMode): void {
  if (mode === true) throw new NotImplementedError('process.stdin.setRawMode in a spawnSync child');
}
Object.defineProperty(refuseRawMode, REFUSAL, { value: true });

/** `mode` is a spawnSync child's refusal, from any bundle copy. */
export function refusesRawMode(mode: unknown): boolean {
  return typeof mode === 'function' && (mode as { [REFUSAL]?: unknown })[REFUSAL] === true;
}

// Node checks the handle on the next tick. A queued resume or refill
// can start the transport between pause() and this check.
export function stopStdinOnPause(
  input: import('@riftydev/io').Duplex,
  tick: (run: () => void) => void,
  isReading: () => boolean,
  stop: () => void,
  delivering?: () => boolean,
): void {
  input.on('pause', () => {
    // Within push(), keep the outstanding read visible until the stop tick.
    // Otherwise maybeReadMore schedules a refill behind that stop and holds a prompt.
    const state = input._readableState;
    const marked = delivering?.();
    if (marked) state.reading = true;
    tick(() => {
      if (marked && !isReading()) state.reading = false;
      // A subscription inside the handler saw reading and skipped its own read(0).
      if (marked && input.listenerCount('readable')) return;
      if (isReading() && !state.flowing) {
        state.reading = false;
        stop();
      }
    });
  });
}
