/**
 * `process.stdout`/`process.stderr` writers + TTY control shape for
 * `NodeProcess` (`process.ts`); split out of it by concern.
 */
import { type Duplex, bytesToString } from '@riftydev/io';
import type { KernelStdioOutputWriter } from '@riftydev/kernel';
import type { Encoding } from './buffer.ts';
import { EventEmitter } from './events.ts';
import {
  OUTPUT_FD,
  OUTPUT_OPTIONS,
  type OutputFdSource,
  encodeChunk,
  outputFd,
  writeOutput,
} from './stdio-fd-source.ts';
import { ttyClasses, ttyControls } from './tty-classes.ts';

/** Registered: the installing and the shaping runtime copy may differ. */
const TTY_STREAMS = Symbol.for('rifty.runtime-js.tty-streams.v1');

type StdioCallback = () => void;
type WriteCallback = (error?: Error | null) => void;

export interface NodeStdioWriter extends EventEmitter {
  write(
    chunk: string | Uint8Array,
    encodingOrCallback?: Encoding | WriteCallback,
    callback?: WriteCallback,
  ): boolean;
  isTTY?: boolean;
  fd: number;
  columns?: number;
  rows?: number;
  getWindowSize?(): [number, number];
  clearLine?(dir?: number, cb?: StdioCallback): boolean;
  cursorTo?(x: number, yOrCb?: number | StdioCallback, cb?: StdioCallback): boolean;
  moveCursor?(dx: number, dy: number, cb?: StdioCallback): boolean;
  clearScreenDown?(cb?: StdioCallback): boolean;
}

export function applyTtyShape(
  stream: NodeStdioWriter,
  isTTY: boolean,
  size: { readonly cols: number; readonly rows: number },
): void {
  stream.isTTY = isTTY;
  if (isTTY) {
    stream.columns = size.cols;
    stream.rows = size.rows;
  } else {
    Reflect.deleteProperty(stream, 'columns');
    Reflect.deleteProperty(stream, 'rows');
  }
  // An installed stream is Node's `tty.WriteStream` exactly while its fd is the terminal.
  const proto = (stream as { [TTY_STREAMS]?: ReturnType<typeof ttyClasses> })[TTY_STREAMS]
    ?.WriteStream.prototype;
  if (!proto) {
    if (isTTY) Object.assign(stream, ttyControls);
    else for (const name of Object.keys(ttyControls)) Reflect.deleteProperty(stream, name);
    return;
  }
  const current = Object.getPrototypeOf(stream);
  if (isTTY && current !== proto) Object.setPrototypeOf(stream, proto);
  if (!isTTY && current === proto) Object.setPrototypeOf(stream, Object.getPrototypeOf(proto));
}

/** Spec stdout/stderr writer: postMessage bytes to the child's stdio port. */
export function makeStdioWriter(
  port: KernelStdioOutputWriter,
  fd: number,
  isTTY: boolean,
  size: { readonly cols: number; readonly rows: number },
  defer: (callback: () => void) => void,
): NodeStdioWriter {
  const descriptor = outputFd(port);
  const stream = Object.assign(new EventEmitter(), {
    isTTY,
    fd,
    write(
      chunk: string | Uint8Array,
      encodingOrCallback?: Encoding | WriteCallback,
      callback?: WriteCallback,
    ) {
      const cb = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
      const bytes = encodeChunk(
        chunk,
        typeof encodingOrCallback === 'string' ? encodingOrCallback : undefined,
      );
      // A passed-in view may share storage with its caller; the semantic writer
      // owns transport, while this adapter preserves Node's non-detaching write.
      try {
        descriptor.write(bytes);
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        defer(() => {
          cb?.(failure);
          stream.emit('error', failure);
        });
        return false;
      }
      if (cb) defer(() => cb(null));
      return true;
    },
  }) as NodeStdioWriter;
  Object.defineProperty(stream, OUTPUT_FD, { value: descriptor });
  if (isTTY) applyTtyShape(stream, true, size);
  return stream;
}

type DefaultOutputSink = (fd: 1 | 2, bytes: Uint8Array) => void;
let defaultOutputSink: DefaultOutputSink | null = null;

/**
 * Byte sink for the no-spec process's fd 1/2. Unset: the REPL console fallback
 * (one console line per write). An embedding host without a kernel spec (the
 * isolate host, ADR-0557; a no-COI project command) routes the exact bytes
 * instead. Returns the sink it replaces.
 */
export function setDefaultProcessOutputSink(
  sink: DefaultOutputSink | null,
): DefaultOutputSink | null {
  const previous = defaultOutputSink;
  defaultOutputSink = sink;
  return previous;
}

let consoleOutput: Readonly<Record<'stdout' | 'stderr', (text: string) => void>> | null = null;

/** Where the global console's own lines go (`installConsole`). Returns what it replaces. */
export function setConsoleOutput(output: typeof consoleOutput): typeof consoleOutput {
  const previous = consoleOutput;
  consoleOutput = output;
  return previous;
}

/** The no-spec process's stdout/stderr writer, resolving its sink per write. */
export function makeDefaultStdioWriter(
  fd: 1 | 2,
  defer: (callback: () => void) => void,
): NodeStdioWriter {
  const consoleWrite = (bytes: Uint8Array): void => {
    const text = bytesToString(bytes, 'utf8');
    // Past the console: a program may have put a stream that writes here in its `_stdout`.
    if (consoleOutput) consoleOutput[fd === 1 ? 'stdout' : 'stderr'](`${text}\n`);
    else if (fd === 1) console.log(text);
    else console.error(text);
  };
  return makeStdioWriter(
    { write: (bytes) => (defaultOutputSink ? defaultOutputSink(fd, bytes) : consoleWrite(bytes)) },
    fd,
    false,
    { cols: 80, rows: 24 },
    defer,
  );
}

/** Node internal/bootstrap/switches/is_main_thread.js dummyDestroy. A pipeline
 * can end stdio. Its descriptor stays open for later writes. */
export function stdioDestroy(process: object) {
  return function destroy(
    this: { _undestroy(): void; _writableState: { emitClose: boolean }; emit(name: string): void },
    error: Error | null,
    done: WriteCallback,
  ) {
    done(error);
    this._undestroy();
    if (!this._writableState.emitClose)
      (process as { nextTick(fn: () => void): void }).nextTick(() => this.emit('close'));
  };
}

/** Preserve the transport descriptor and TTY settings. Duplex owns buffering and callbacks. */
export function installOutputStreams(
  process: object,
  DuplexClass: typeof Duplex,
  outputs: readonly ('stdout' | 'stderr')[] = ['stdout', 'stderr'],
): void {
  const target = process as { stdout: NodeStdioWriter; stderr: NodeStdioWriter };
  for (const name of outputs) {
    const writer = Object.getOwnPropertyDescriptor(target, name)?.value as
      | (NodeStdioWriter & { [OUTPUT_FD]?: OutputFdSource })
      | undefined;
    const descriptor = writer?.[OUTPUT_FD];
    if (!writer || !descriptor) continue;
    const stream = new DuplexClass({
      readable: false,
      ...OUTPUT_OPTIONS,
      write: (chunk: string | Uint8Array, encoding: string, done: WriteCallback) =>
        writeOutput(descriptor, chunk, encoding, done),
      destroy: stdioDestroy(process),
    } as unknown as ConstructorParameters<typeof DuplexClass>[0]) as unknown as NodeStdioWriter;
    Object.defineProperty(stream, OUTPUT_FD, { value: descriptor });
    Object.defineProperty(stream, TTY_STREAMS, { value: ttyClasses(DuplexClass) });
    stream.fd = writer.fd;
    // `pipe()` does not end it (`getStdout`).
    Object.assign(stream, { _isStdio: true });
    applyTtyShape(stream, writer.isTTY === true, {
      cols: writer.columns ?? 80,
      rows: writer.rows ?? 24,
    });
    target[name] = stream;
  }
}
