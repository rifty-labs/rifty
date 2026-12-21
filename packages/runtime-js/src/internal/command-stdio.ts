import { Duplex } from '@riftydev/io';
import { installInputStream, makeStdinReader } from '../builtins/process-stdin-reader.ts';
import { installOutputStreams, makeDefaultStdioWriter } from '../builtins/process-stdio-writer.ts';
import { riftyProcess } from '../builtins/process.ts';
import { captureProcessStdio } from '../builtins/stdio-fd-source.ts';

/** The process descriptor restore covers the streams and PROCESS_FDS. */
export function openCommandStdio(
  input: { read(): Promise<Uint8Array | null> } | undefined | 'host',
  outputs: readonly ('stdout' | 'stderr')[] = ['stdout', 'stderr'],
): void {
  const proc = riftyProcess;
  // runBin shares the host stream. runtime.writeStdin can queue bytes between calls.
  const reader = input === 'host' ? undefined : makeStdinReader(undefined, false, undefined, input);
  if (reader) {
    if (!input) reader.end();
    proc.stdin = reader.stdin;
    installInputStream(proc, Duplex);
  }
  const streams = {
    stdin: reader?.stdin ?? 'host',
    stdout: makeDefaultStdioWriter(1, proc.nextTick),
    stderr: makeDefaultStdioWriter(2, proc.nextTick),
  };
  captureProcessStdio(proc, streams);
  for (const name of outputs) proc[name] = streams[name];
  installOutputStreams(proc, Duplex, outputs);
}
