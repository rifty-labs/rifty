import { Duplex } from '@riftydev/io';
import { installInputStream, makeStdinReader } from '../builtins/process-stdin-reader.ts';
import { installOutputStreams, makeDefaultStdioWriter } from '../builtins/process-stdio-writer.ts';
import { riftyProcess } from '../builtins/process.ts';
import { captureProcessStdio } from '../builtins/stdio-fd-source.ts';

/** Each shell invocation gets new streams, including after an earlier end() or destroy(). */
export function openCommandStdio(input?: { read(): Promise<Uint8Array | null> }): () => void {
  const proc = riftyProcess;
  const previous = { stdin: proc.stdin, stdout: proc.stdout, stderr: proc.stderr };
  const reader = makeStdinReader(proc.nextTick, undefined, false, undefined, input);
  if (!input) reader.end();
  proc.stdin = reader.stdin;
  installInputStream(proc, Duplex);
  proc.stdout = makeDefaultStdioWriter(1, proc.nextTick);
  proc.stderr = makeDefaultStdioWriter(2, proc.nextTick);
  installOutputStreams(proc, Duplex);
  const restore = captureProcessStdio(proc);
  return () => {
    restore();
    Object.assign(proc, previous);
  };
}
