/** `tty.ReadStream`/`WriteStream` over one stream core (ADR-0619). */
import { type Duplex, NotImplementedError } from '@riftydev/io';
import type { TtyMode } from '@riftydev/kernel';

/** Posts this process's terminal mode events; registered across bundle copies. */
export const TTY_MODE = Symbol.for('rifty.runtime-js.tty-mode.v1');
/** This process's mode event (no `pid`), or one relayed from descendant `pid`. */
export type TtyModePost = (mode: TtyMode, pid?: number) => void;
/** `process[TTY_FDS]`: which of fds 0–2 are the terminal, whatever streams replace them. */
export const TTY_FDS = Symbol.for('rifty.runtime-js.tty-fds.v1');
/** `process[TTY_SCREEN]`: the process's terminal size, the tty's winsize: never a stream's. */
export const TTY_SCREEN = Symbol.for('rifty.runtime-js.tty-screen.v1');
type ResizeListener = (cols: number, rows: number) => void;
export interface TtyScreen {
  readonly cols: number;
  readonly rows: number;
  /** Hears each change of size; returns its removal. */
  onResize(listener: ResizeListener): () => void;
  set(cols: number, rows: number): void;
}

/** This process's terminal size: written by its bootstrap and its resize, nothing else. */
export function setTtyScreen(proc: object, cols: number, rows: number): void {
  const held = (proc as { [TTY_SCREEN]?: TtyScreen })[TTY_SCREEN];
  if (held) {
    held.set(cols, rows);
    return;
  }
  const listeners = new Set<ResizeListener>();
  const screen = {
    cols,
    rows,
    onResize(listener: ResizeListener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(next: number, nextRows: number) {
      if (next === screen.cols && nextRows === screen.rows) return;
      screen.cols = next;
      screen.rows = nextRows;
      for (const listener of [...listeners]) listener(next, nextRows);
    },
  };
  Object.defineProperty(proc, TTY_SCREEN, { value: screen, configurable: true });
}
const CLASSES = Symbol.for('rifty.runtime-js.tty-classes.v1');

export interface TtyClasses {
  readonly ReadStream: { readonly prototype: object };
  readonly WriteStream: { readonly prototype: object };
}

interface TtyReadable {
  isRaw: boolean;
  [TTY_MODE]?: TtyModePost;
}

/** Node's: the terminal mode changes, then `isRaw`; returns the stream. */
export function setRawMode<T extends TtyReadable>(this: T, flag: unknown): T {
  const raw = !!flag;
  // libuv's uv_tty_set_mode: the same mode again changes nothing.
  if (raw !== this.isRaw) this[TTY_MODE]?.(raw);
  this.isRaw = raw;
  return this;
}

/** One pair of classes per stream core, shared by every bundle copy. */
export function ttyClasses(DuplexClass: typeof Duplex): TtyClasses {
  const owner = DuplexClass as unknown as { [CLASSES]?: TtyClasses };
  const existing = owner[CLASSES];
  if (existing) return existing;
  // Node's arity; a second stream on a terminal fd needs a tty handle rifty lacks. Named by
  // their keys: a bundler renames a `function ReadStream` declaration (ADR-0571).
  const { ReadStream, WriteStream } = {
    // biome-ignore lint/complexity/useArrowFunction: a class must be constructible.
    ReadStream: function (_fd: number, _options?: unknown): never {
      throw new NotImplementedError('tty.ReadStream');
    },
    // biome-ignore lint/complexity/useArrowFunction: a class must be constructible.
    WriteStream: function (_fd: number): never {
      throw new NotImplementedError('tty.WriteStream');
    },
  };
  for (const Class of [ReadStream, WriteStream]) {
    Object.setPrototypeOf(Class, DuplexClass);
    Class.prototype = Object.create(DuplexClass.prototype, {
      constructor: { value: Class, writable: true, configurable: true },
    });
  }
  Object.defineProperty(ReadStream.prototype, 'setRawMode', {
    value: setRawMode,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(WriteStream.prototype, 'isTTY', {
    value: true,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  const classes = { ReadStream, WriteStream } as TtyClasses;
  Object.defineProperty(owner, CLASSES, { value: classes });
  return classes;
}
