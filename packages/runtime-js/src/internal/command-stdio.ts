import { Duplex } from '@riftydev/io';
import { stdinInheritHook } from '../builtins/process-stdin-inherit.ts';
import { installInputStream, makeStdinReader } from '../builtins/process-stdin-reader.ts';
import { installOutputStreams, makeDefaultStdioWriter } from '../builtins/process-stdio-writer.ts';
import { riftyProcess } from '../builtins/process.ts';
import { captureProcessStdio } from '../builtins/stdio-fd-source.ts';

/** The process descriptor restore covers the streams and PROCESS_FDS. */
export function openCommandStdio(
  input?: { read(): Promise<Uint8Array | null> } | 'host',
): (() => void) | undefined {
  const proc = riftyProcess;
  const inherit = input === 'host' ? stdinInheritHook(proc.stdin) : undefined;
  const reader = makeStdinReader(undefined, false, undefined, input === 'host' ? undefined : input);
  if (!input) reader.end();
  proc.stdin = reader.stdin;
  installInputStream(proc, Duplex);
  proc.stdout = makeDefaultStdioWriter(1, proc.nextTick);
  proc.stderr = makeDefaultStdioWriter(2, proc.nextTick);
  installOutputStreams(proc, Duplex);
  captureProcessStdio(proc);
  return inherit?.({ data: reader.push, end: reader.end });
}
