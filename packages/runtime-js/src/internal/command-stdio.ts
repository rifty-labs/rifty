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
  if (input !== 'host') {
    const reader = makeStdinReader(undefined, false, undefined, input);
    if (!input) reader.end();
    proc.stdin = reader.stdin;
    installInputStream(proc, Duplex);
  }
  for (const name of outputs)
    proc[name] = makeDefaultStdioWriter(name === 'stdout' ? 1 : 2, proc.nextTick);
  installOutputStreams(proc, Duplex, outputs);
  captureProcessStdio(proc);
}
