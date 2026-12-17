/** Registered across the pre-entry and node-entry runtime bundle copies. */
import type { NodeStdioWriter } from './process-stdio-writer.ts';

export const STDIN_FD = Symbol.for('rifty.runtime-js.stdin-fd.v1');
export interface StdinFdSource {
  readonly closed: boolean;
  readSync(length: number): Uint8Array;
  read(length: number, callback: (error: Error | null, bytes?: Uint8Array) => void): void;
  close(): void;
}

export const OUTPUT_FD = Symbol.for('rifty.runtime-js.output-fd.v1');
export const PROCESS_FDS = Symbol.for('rifty.runtime-js.process-fds.v1');
export interface OutputFdSource {
  isFile?: boolean;
  readonly closed: boolean;
  write(bytes: Uint8Array): void;
  close(): void;
}
export interface ProcessFdSources {
  /** Bound by the active builtin bundle; invoked only on the first stdout access. */
  createFileStdout?: () => NodeStdioWriter;
  readonly stdin?: StdinFdSource;
  readonly stdinIsTTY: boolean;
  readonly stdout?: OutputFdSource;
  readonly stderr?: OutputFdSource;
}

interface Stdio {
  stdin?: unknown;
  stdout: unknown;
  stderr: unknown;
}

/** Capture the host sources before guests can replace the stream properties. */
export function captureProcessStdio(process: Stdio, streams = process): () => void {
  const before = Object.getOwnPropertyDescriptor(process, PROCESS_FDS);
  const input = streams.stdin as { [STDIN_FD]?: StdinFdSource; isTTY?: boolean } | undefined;
  const host =
    streams !== process && streams.stdin === 'host'
      ? (before?.value as ProcessFdSources)
      : undefined;
  const stdout = streams.stdout as { [OUTPUT_FD]?: OutputFdSource };
  const stderr = streams.stderr as { [OUTPUT_FD]?: OutputFdSource };
  const sources: ProcessFdSources = {
    stdin: host ? host.stdin : input?.[STDIN_FD],
    stdinIsTTY: host ? host.stdinIsTTY : input?.isTTY === true,
    stdout: stdout[OUTPUT_FD],
    stderr: stderr[OUTPUT_FD],
  };
  Object.defineProperty(process, PROCESS_FDS, { value: sources, configurable: true });
  return () => {
    if (before) Object.defineProperty(process, PROCESS_FDS, before);
    else Reflect.deleteProperty(process, PROCESS_FDS);
  };
}
