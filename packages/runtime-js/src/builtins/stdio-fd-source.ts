/** Registered across the pre-entry and node-entry runtime bundle copies. */
import { NotImplementedError, type StdinState } from '@riftydev/io';
import type { KernelProcessOutput, KernelStdioOutputWriter } from '@riftydev/kernel';
import type { NodeStdioWriter } from './process-stdio-writer.ts';
import { TTY_FDS } from './tty-classes.ts';

export const STDIN_FD = Symbol.for('rifty.runtime-js.stdin-fd.v1');
export interface StdinFdSource {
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
/**
 * fds 1 and 2 of a process: the absolute path each is open on (a redirect's file, `/dev/null`),
 * null for a terminal or a pipe.
 */
export type OutputPaths = readonly [stdout: string | null, stderr: string | null];
export const NULL_DEVICE = '/dev/null';
export interface OutputFdSource {
  /** Its {@link OutputPaths} entry; absent: this realm was not told what the fd is. */
  path?: string | null;
  readonly closed: boolean;
  write(bytes: Uint8Array): void;
  close(): void;
}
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
      port.write(new Uint8Array(bytes));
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
export function nameOutputs(process: object, paths: OutputPaths = [null, null]): void {
  const fds = (process as { [PROCESS_FDS]?: ProcessFdSources })[PROCESS_FDS];
  if (fds?.stdout) fds.stdout.path = paths[0];
  if (fds?.stderr) fds.stderr.path = paths[1];
}

/** Node writes such a stdout through `fs.writeSync`. `/dev/null` too: here it stays a plain sink. */
export const isFilePath = (path: string | null | undefined): boolean =>
  typeof path === 'string' && path !== NULL_DEVICE;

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
