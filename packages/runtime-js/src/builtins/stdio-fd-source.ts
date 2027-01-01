/** Registered across the pre-entry and node-entry runtime bundle copies. */
import { NotImplementedError, type StdinState, unpooledFromString } from '@riftydev/io';
import type { KernelProcessOutput, KernelStdioOutputWriter } from '@riftydev/kernel';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import type { OutputKinds } from './child_process-output-kind.ts';
import type { NodeStdioWriter } from './process-stdio-writer.ts';

/** `process[TTY_FDS]`: which of fds 0–2 are the terminal, whatever streams replace them. */
export const TTY_FDS = Symbol.for('rifty.runtime-js.tty-fds.v1');

export const STDIN_FD = Symbol.for('rifty.runtime-js.stdin-fd.v1');
export interface StdinFdSource {
  isFile(): boolean;
  readonly closed: boolean;
  /** Input not here yet is being read (Node's loop waits for it): the stream, or an `fs.read(0)`. */
  readonly awaited: boolean;
  readSync(length: number): Uint8Array;
  /** Block up to `ms` until `readSync` would not; `'none'` once the time passed. Takes nothing. */
  waitSync(ms: number): StdinState;
  read(length: number, callback: (error: Error | null, bytes?: Uint8Array) => void): void;
  close(): void;
}

export const OUTPUT_FD = Symbol.for('rifty.runtime-js.output-fd.v1');
export const PROCESS_FDS = Symbol.for('rifty.runtime-js.process-fds.v1');
export const NULL_DEVICE = '/dev/null';
/** Modes as Node's: `child_process` makes socket pairs, a shell and other hosts pipes. */
export const TTY = 0o20600;
export const PIPE = 0o10600;
export const SOCKET = 0o140777;
/** What an output is open on: a stream's mode, 0 when it is not known; a file, by path and `ino`. */
export type Output = number | typeof NULL_DEVICE | readonly [path: string, ino: number];
/** Of fds 1 and 2. To a program, not a thread: a terminal's says nothing, its bootstrap does. */
export type Outputs = readonly [stdout: Output, stderr: Output];
export interface OutputFdSource {
  /** Absent: this realm was not told. */
  on?: Output;
  /** Of a same-realm child's, as its `stdio` was: a file or not. */
  file?: boolean;
  readonly closed: boolean;
  write(bytes: Uint8Array): void;
  close(): void;
}
/** Node's stdout/stderr on a pipe or TTY write a string natively: never the pool. */
export function encodeChunk(chunk: string | Uint8Array, encoding = 'utf8'): Uint8Array {
  return typeof chunk === 'string' ? unpooledFromString(chunk, encoding) : chunk;
}

/** One write path for stdio and a program's own tty.WriteStream. */
export const OUTPUT_OPTIONS = { decodeStrings: false, emitClose: false, allowHalfOpen: false };
export function writeOutput(
  descriptor: OutputFdSource,
  chunk: string | Uint8Array,
  encoding: string,
  done: (error?: Error) => void,
): void {
  assertGuestAlive();
  try {
    descriptor.write(encodeChunk(chunk, encoding));
  } catch (error) {
    done(error as Error);
    return;
  }
  done();
}

// Of the load: a program may replace the global one, and Node writes its report natively.
const { Uint8Array: HostUint8Array } = globalThis;
/** An fd over the kernel's writer: open until closed. */
export function outputFd(port: KernelStdioOutputWriter): OutputFdSource {
  let closed = false;
  const badFd = () => Object.assign(new Error('bad file descriptor'), { code: 'EBADF' });
  return {
    get closed() {
      return closed;
    },
    write(bytes) {
      if (closed) throw badFd();
      port.write(new HostUint8Array(bytes));
    },
    close() {
      if (closed) throw badFd();
      closed = true;
    },
  };
}

export interface ProcessFdSources {
  /** Bound by the active builtin bundle; invoked only on the first stdout access. */
  createFileStdout?: () => NodeStdioWriter;
  readonly stdin?: StdinFdSource;
  readonly stdout?: OutputFdSource;
  readonly stderr?: OutputFdSource;
}

/** A process's bootstrap told it what its outputs are. */
export function nameOutputs(process: object, [stdout, stderr]: Outputs, kinds?: OutputKinds): void {
  const fds = (process as { [PROCESS_FDS]?: ProcessFdSources })[PROCESS_FDS];
  if (fds?.stdout) fds.stdout.on = stdout;
  if (fds?.stderr) fds.stderr.on = stderr;
  if (!kinds) return;
  for (const name of ['stdout', 'stderr'] as const) {
    const source = fds?.[name];
    if (source && kinds[name] !== 'unknown') source.file = kinds[name] === 'file';
  }
}

/** A file of this filesystem? `undefined`: not known. A host's own output (`on` absent) is none. */
export const isFileOutput = (source: OutputFdSource): boolean | undefined =>
  source.file ?? (source.on === 0 ? undefined : typeof source.on === 'object');

interface Stdio {
  stdin?: unknown;
  stdout: unknown;
  stderr: unknown;
}

/**
 * Capture the host sources before guests can replace the stream properties. `output`: a thread's
 * fd 1/2 are its process's, not its own `process.stdout`/`stderr`.
 */
export function captureProcessStdio(
  process: Stdio,
  streams = process,
  output?: KernelProcessOutput,
): () => void {
  const before = Object.getOwnPropertyDescriptor(process, PROCESS_FDS);
  const input = streams.stdin as { [STDIN_FD]?: StdinFdSource } | undefined;
  const host =
    streams !== process && streams.stdin === 'host'
      ? (before?.value as ProcessFdSources)
      : undefined;
  const stdout = streams.stdout as { [OUTPUT_FD]?: OutputFdSource };
  const stderr = streams.stderr as { [OUTPUT_FD]?: OutputFdSource };
  const sources: ProcessFdSources = {
    stdin: host ? host.stdin : input?.[STDIN_FD],
    stdout: output ? outputFd(output.stdout) : stdout[OUTPUT_FD],
    stderr: output ? outputFd(output.stderr) : stderr[OUTPUT_FD],
  };
  Object.defineProperty(process, PROCESS_FDS, { value: sources, configurable: true });
  return () => {
    if (before) Object.defineProperty(process, PROCESS_FDS, before);
    else Reflect.deleteProperty(process, PROCESS_FDS);
  };
}

export function outputsOf(process: object): Outputs {
  const tty = (process as { [TTY_FDS]?: readonly boolean[] })[TTY_FDS];
  const fds = (process as { [PROCESS_FDS]?: ProcessFdSources })[PROCESS_FDS];
  return [tty?.[1] ? TTY : (fds?.stdout?.on ?? 0), tty?.[2] ? TTY : (fds?.stderr?.on ?? 0)];
}

/** The process reads fd 0. The host's input holds no loop: whoever ends the process on it asks. */
export function awaitsStdin(process: object): boolean {
  const fds = (process as { [PROCESS_FDS]?: ProcessFdSources })[PROCESS_FDS];
  return fds?.stdin?.awaited === true;
}

/**
 * fd 0 written. Node's TTY handle is read-write: the bytes reach the terminal, here
 * through fd 1 or 2 when one is it. A pipe's fd 0 is read-only: null.
 */
export function terminalInputWriter(process: object): OutputFdSource | null {
  const tty = (process as { [TTY_FDS]?: readonly boolean[] })[TTY_FDS];
  if (tty?.[0] !== true) return null;
  const fds = (process as { [PROCESS_FDS]?: ProcessFdSources })[PROCESS_FDS];
  const open = [tty[1] && fds?.stdout, tty[2] && fds?.stderr].find((fd) => fd && !fd.closed);
  if (!open) {
    throw new NotImplementedError('tty.ReadStream.write', 'neither fd 1 nor fd 2 is the terminal');
  }
  return open;
}
