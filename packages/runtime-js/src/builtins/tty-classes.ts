/** `tty.ReadStream`/`WriteStream` over one stream core (ADR-0619). */
import {
  type Duplex,
  NotImplementedError,
  deferTask,
  loadBuiltin,
  nodeInternals,
} from '@riftydev/io';
import { format } from '@riftydev/io/internal';
import type { TtyMode } from '@riftydev/kernel';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import { nodeError } from '../internal/node-validators.ts';
import { readActiveNodeProcess } from './process-bootstrap-identity.ts';
import {
  OUTPUT_FD,
  OUTPUT_OPTIONS,
  type OutputFdSource,
  PROCESS_FDS,
  type ProcessFdSources,
  TTY_FDS,
  terminalInputWriter,
  writeOutput,
} from './stdio-fd-source.ts';
import { queueRequestTurn } from './timers.ts';
import { getColorDepth, hasColors } from './tty-colors.ts';

/** Posts this process's terminal mode events; registered across bundle copies. */
export const TTY_MODE = Symbol.for('rifty.runtime-js.tty-mode.v1');
/** This process's mode event (no `pid`), or one relayed from descendant `pid`. */
export type TtyModePost = (mode: TtyMode, pid?: number) => void;
export { TTY_FDS } from './stdio-fd-source.ts';
/** `process[TTY_SCREEN]`: the process's terminal size, the tty's winsize: never a stream's. */
export const TTY_SCREEN = Symbol.for('rifty.runtime-js.tty-screen.v1');
type ResizeListener = (cols: number, rows: number) => void;
export interface TtyScreen {
  readonly cols: number;
  readonly rows: number;
  /** Hears each change of size; returns its removal. */
  onResize(listener: ResizeListener): () => void;
  /** Whether the size changed. */
  set(cols: number, rows: number): boolean;
}

/** This process's terminal size: written by its bootstrap and its resize. Whether a known one changed. */
export function setTtyScreen(proc: object, cols: number, rows: number): boolean {
  const held = (proc as { [TTY_SCREEN]?: TtyScreen })[TTY_SCREEN];
  if (held) return held.set(cols, rows);
  const listeners = new Set<ResizeListener>();
  const screen = {
    cols,
    rows,
    onResize(listener: ResizeListener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(next: number, nextRows: number) {
      if (next === screen.cols && nextRows === screen.rows) return false;
      screen.cols = next;
      screen.rows = nextRows;
      for (const listener of [...listeners]) listener(next, nextRows);
      return true;
    },
  };
  Object.defineProperty(proc, TTY_SCREEN, { value: screen, configurable: true });
  return false;
}
const CLASSES = Symbol.for('rifty.runtime-js.tty-classes.v1');
/** A TTY stdin's event-loop hold: `ref()` passes true, `unref()` false. */
export const TTY_REF = Symbol.for('rifty.runtime-js.tty-ref.v1');

// Node's TTY socket members (own and `net.Socket.prototype`'s) rifty's `stream.Duplex` lacks,
// loud by name: parity `process/tty-stdin-surface`. `_final` stays absent (a Writable calls a
// present one at `end()`).
export const SOCKET_METHODS = [
  '_getpeername',
  '_getsockname',
  '_onTimeout',
  '_reset',
  '_unrefTimer',
  '_writeGeneric',
  'address',
  'connect',
  'destroySoon',
  'getTypeOfService',
  'resetAndDestroy',
  'setKeepAlive',
  'setNoDelay',
  'setTimeout',
  'setTypeOfService',
] as const;
export const SOCKET_PROPERTIES = [
  '_bytesDispatched',
  '_closeAfterHandlingError',
  '_connecting',
  '_hadError',
  '_handle',
  '_host',
  '_parent',
  '_pendingData',
  '_pendingEncoding',
  '_server',
  '_sockname',
  'bufferSize',
  'bytesRead',
  'bytesWritten',
  'connecting',
  'localAddress',
  'localFamily',
  'localPort',
  'pending',
  'readyState',
  'remoteAddress',
  'remoteFamily',
  'remotePort',
  'server',
] as const;

export interface TtyClasses {
  readonly ReadStream: { readonly prototype: object };
  readonly WriteStream: { readonly prototype: object };
}

interface TtyReadable {
  isRaw: boolean;
  [TTY_MODE]?: TtyModePost;
  [TTY_REF]?: (held: boolean) => void;
}

/** `net.Socket#ref`/`unref` on the stdin's read: returns the stream. */
function holdLoop(stream: TtyReadable, held: boolean, name: string): void {
  const hold = stream[TTY_REF];
  if (!hold) throw new NotImplementedError(`tty.ReadStream.${name}`, 'not the process stdin');
  hold(held);
}

/** Node's: the terminal mode changes, then `isRaw`; returns the stream. */
export function setRawMode<T extends TtyReadable>(this: T, flag: unknown): T {
  assertGuestAlive();
  const raw = !!flag;
  // libuv's uv_tty_set_mode: the same mode again changes nothing.
  if (raw !== this.isRaw) this[TTY_MODE]?.(raw);
  this.isRaw = raw;
  return this;
}

const InvalidFd = nodeError(RangeError, 'ERR_INVALID_FD', (_, fd: unknown) =>
  format('"fd" must be a positive integer: %s', fd),
);

function initFailed(): never {
  const { codes } = nodeInternals('internal/errors') as unknown as {
    codes: { ERR_SYSTEM_ERROR: new (info: object) => Error & { code: string } };
  };
  const error = new codes.ERR_SYSTEM_ERROR({
    errno: -22,
    code: 'EINVAL',
    message: 'invalid argument',
    syscall: 'uv_tty_init',
  });
  error.code = 'ERR_TTY_INIT_FAILED';
  error.message = 'TTY initialization failed: uv_tty_init returned EINVAL (invalid argument)';
  throw error;
}

interface ScreenWriter {
  columns: number;
  rows: number;
  destroyed: boolean;
  emit(event: string, ...args: unknown[]): void;
}

/** The running process: a same-realm child's own, never the realm's first. */
function ttyProcess() {
  return (readActiveNodeProcess() ?? loadBuiltin('process')) as {
    [PROCESS_FDS]: ProcessFdSources;
    [TTY_FDS]?: readonly boolean[];
    [TTY_SCREEN]: TtyScreen;
  };
}

/** Node listens for SIGWINCH on stdio alone. A separately opened writer keeps its snapshot. */
function _refreshSize(this: ScreenWriter): void {
  if (this.destroyed)
    throw new TypeError("Cannot read properties of null (reading 'getWindowSize')");
  const { cols, rows } = ttyProcess()[TTY_SCREEN];
  if (this.columns === cols && this.rows === rows) return;
  this.columns = cols;
  this.rows = rows;
  this.emit('resize');
}

export const ttyControls = {
  getWindowSize(this: ScreenWriter) {
    return [this.columns, this.rows];
  },
  cursorTo(this: ScreenWriter, x: number, y?: number, cb?: unknown) {
    return control('cursorTo', this, x, y, cb);
  },
  moveCursor(this: ScreenWriter, dx: number, dy: number, cb?: unknown) {
    return control('moveCursor', this, dx, dy, cb);
  },
  clearLine(this: ScreenWriter, dir: number, cb?: unknown) {
    return control('clearLine', this, dir, cb);
  },
  clearScreenDown(this: ScreenWriter, cb?: unknown) {
    return control('clearScreenDown', this, cb);
  },
};

function control(name: string, ...args: unknown[]) {
  const readline = loadBuiltin('readline');
  const fn = readline?.[name];
  if (typeof fn !== 'function') throw new NotImplementedError(`tty.WriteStream.${name}`);
  return Reflect.apply(fn, readline, args);
}

/** On the prototype, as Node's: a subclass's own run, and reach these through `super`. */
const writerHooks = {
  _read() {
    throw new NotImplementedError('tty.WriteStream.read');
  },
  _write(
    this: { [OUTPUT_FD]: OutputFdSource },
    chunk: string | Uint8Array,
    encoding: string,
    done: (error?: Error) => void,
  ) {
    writeOutput(this[OUTPUT_FD], chunk, encoding, done);
  },
  _destroy(this: ScreenWriter, error: Error | null, done: (error: Error | null) => void) {
    done(error);
    // The handle closes after the turn's immediates.
    deferTask(() => queueRequestTurn(() => this.emit('close', !!error)));
  },
};

function openWriter(
  fd: number,
  Core: typeof Duplex,
  target: typeof Core | ((fd: number) => Duplex),
): Duplex {
  assertGuestAlive();
  if ((fd | 0) !== fd || fd < 0) throw new InvalidFd(fd);
  const proc = ttyProcess();
  const { stdin, stdout, stderr } = proc[PROCESS_FDS];
  const source = fd === 0 ? stdin : fd === 1 ? stdout : fd === 2 ? stderr : undefined;
  if (fd > 2 || source?.closed) initFailed();
  if (!proc[TTY_FDS]?.[fd]) {
    const on = (fd === 1 ? stdout : stderr)?.on;
    if (fd === 0 ? stdin?.isFile() : typeof on === 'object' || typeof on === 'string') initFailed();
    throw new NotImplementedError('tty.WriteStream', 'pipe');
  }
  const { cols, rows } = proc[TTY_SCREEN];
  const stream: Duplex = Reflect.construct(
    Core,
    [{ readableHighWaterMark: 0, ...OUTPUT_OPTIONS }],
    target,
  );
  // Asked per use: a prompt can open fd 0 and send its bytes elsewhere.
  Object.defineProperty(stream, OUTPUT_FD, {
    get: () => (fd === 0 ? terminalInputWriter(proc) : source),
  });
  // stdout/stderr share the prototype. A CLI can probe their absent _handle or bytesWritten.
  socketGaps(stream, 'WriteStream');
  return Object.assign(stream, { columns: cols, rows });
}

function socketGaps(target: object, key: string): void {
  const gap = (name: string) => () => {
    throw new NotImplementedError(`tty.${key}.${name}`);
  };
  // A subclass's own member stays.
  for (const name of SOCKET_METHODS) {
    if (name in target) continue;
    Object.defineProperty(target, name, { value: gap(name), writable: true, configurable: true });
  }
  for (const name of SOCKET_PROPERTIES) {
    if (name in target) continue;
    Object.defineProperty(target, name, { get: gap(name), configurable: true });
  }
}

/** One pair of classes per stream core, shared by every bundle copy. */
export function ttyClasses(DuplexClass: typeof Duplex): TtyClasses {
  const owner = DuplexClass as unknown as { [CLASSES]?: TtyClasses };
  const existing = owner[CLASSES];
  if (existing) return existing;
  // Keep the names through bundling (ADR-0571) and Node's arities.
  const { ReadStream, WriteStream } = {
    // biome-ignore lint/complexity/useArrowFunction: a class must be constructible.
    ReadStream: function (_fd: number, _options?: unknown): never {
      throw new NotImplementedError('tty.ReadStream');
    },
    WriteStream: function (this: unknown, fd: number): Duplex {
      if (!new.target && this instanceof WriteStream)
        throw new NotImplementedError('tty.WriteStream.call');
      return openWriter(fd, DuplexClass, new.target ?? WriteStream);
    },
  };
  for (const Class of [ReadStream, WriteStream]) {
    Object.setPrototypeOf(Class, DuplexClass);
    const proto = Class.prototype;
    Object.setPrototypeOf(proto, DuplexClass.prototype);
    const methods: Record<string, unknown> = {
      // Only an active read can hold the loop. Writes to the terminal are synchronous.
      ref(this: TtyReadable) {
        if (Class === ReadStream) holdLoop(this, true, 'ref');
        return this;
      },
      unref(this: TtyReadable) {
        if (Class === ReadStream) holdLoop(this, false, 'unref');
        return this;
      },
    };
    if (Class === ReadStream) {
      methods.setRawMode = setRawMode;
      socketGaps(proto, 'ReadStream');
    } else Object.assign(methods, writerHooks);
    for (const [name, value] of Object.entries(methods)) {
      Object.defineProperty(proto, name, {
        value,
        writable: true,
        configurable: true,
      });
    }
  }
  Object.assign(WriteStream.prototype, {
    isTTY: true,
    getColorDepth,
    hasColors,
    _refreshSize,
    ...ttyControls,
  });
  const classes = { ReadStream, WriteStream } as TtyClasses;
  Object.defineProperty(owner, CLASSES, { value: classes });
  return classes;
}
