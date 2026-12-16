import { Duplex, unpooledCopy } from '@riftydev/io';
import { installOutputStreams, makeDefaultStdioWriter } from '../builtins/process-stdio-writer.ts';
import { type NodeStdin, riftyProcess } from '../builtins/process.ts';
import { captureProcessStdio } from '../builtins/stdio-fd-source.ts';
import { ref, unref } from './event-loop-keepalive.ts';

/** Each shell invocation gets new streams, including after an earlier end() or destroy(). */
export function openCommandStdio(input?: { read(): Promise<Uint8Array | null> }): () => void {
  const proc = riftyProcess;
  const previous = { stdin: proc.stdin, stdout: proc.stdout, stderr: proc.stderr };
  const stdin = new Duplex({
    writable: false,
    read() {
      if (!input) return void stdin.push(null);
      ref();
      void input
        .read()
        .then(
          (bytes) => {
            if (!stdin.destroyed) stdin.push(bytes === null ? null : unpooledCopy(bytes));
          },
          (error) => stdin.destroy(error),
        )
        .finally(unref);
    },
  } as ConstructorParameters<typeof Duplex>[0]);
  proc.stdin = Object.assign(stdin, { fd: 0, isTTY: false }) as unknown as NodeStdin;
  proc.stdout = makeDefaultStdioWriter(1, proc.nextTick);
  proc.stderr = makeDefaultStdioWriter(2, proc.nextTick);
  installOutputStreams(proc, Duplex);
  const restore = captureProcessStdio(proc);
  return () => {
    restore();
    Object.assign(proc, previous);
  };
}
