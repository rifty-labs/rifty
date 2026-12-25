import { NotImplementedError, type StdinState } from '@riftydev/io';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import { fsError } from './fs-errors.ts';
import { checkedSliceBounds, readPositionOf } from './fs-read-arguments.ts';
import { Stats } from './fs-stats.ts';
import { runNodeCallback } from './process-lifecycle-events.ts';
import { publicNodeProcess } from './process-public.ts';
import { bytesOf } from './view-bytes.ts';

import {
  PROCESS_FDS,
  type ProcessFdSources,
  type StdinFdSource,
  terminalInputWriter,
} from './stdio-fd-source.ts';

function descriptors(): ProcessFdSources {
  assertGuestAlive();
  const source = (publicNodeProcess() as { [PROCESS_FDS]?: ProcessFdSources })[PROCESS_FDS];
  if (!source) throw new NotImplementedError('fs.stdio', 'process has no descriptor sources');
  return source;
}
function stdin(): StdinFdSource {
  const source = descriptors().stdin;
  if (!source) throw new NotImplementedError('fs.stdin', 'process has no descriptor input source');
  return source;
}
function assertInput(syscall: string): StdinFdSource {
  const source = stdin();
  if (source.closed) throw fsError('EBADF', undefined, syscall);
  return source;
}
export function closeStdin(): void {
  assertInput('close').close();
}
export function readStdinSync(
  buffer: ArrayBufferView,
  offset: number,
  length: number,
  position: number | null,
): number {
  const source = assertInput('read');
  if (position !== null) throw fsError('ESPIPE', undefined, 'read');
  const bytes = source.readSync(length);
  bytesOf(buffer, offset, bytes.length).set(bytes);
  return bytes.length;
}
/** {@link StdinFdSource.waitSync} of the process's fd 0. */
export function waitStdinSync(ms: number): StdinState {
  return assertInput('poll').waitSync(ms);
}
export function readStdin(
  buffer: ArrayBufferView,
  options: { offset?: number; length?: number; position?: number | bigint | null },
  callback: (error: NodeJS.ErrnoException | null, count?: number, buffer?: ArrayBufferView) => void,
): void {
  const offset = options.offset ?? 0;
  const length = options.length ?? buffer.byteLength - offset;
  checkedSliceBounds(buffer, offset, length);
  const source = assertInput('read');
  if (readPositionOf(options.position, length) !== null) throw fsError('ESPIPE', undefined, 'read');
  source.read(length, (error, bytes) => {
    if (error) {
      runNodeCallback(callback, error);
      return;
    }
    bytesOf(buffer, offset, bytes!.length).set(bytes!);
    runNodeCallback(callback, null, bytes!.length, buffer);
  });
}
export function writeStdio(fd: number, bytes: Uint8Array, position: number | null = null): number {
  const source =
    fd === 0
      ? stdin().closed
        ? null
        : terminalInputWriter(publicNodeProcess())
      : fd === 1
        ? descriptors().stdout
        : descriptors().stderr;
  if (!source || source.closed) throw fsError('EBADF', undefined, 'write');
  if (position !== null) throw fsError('ESPIPE', undefined, 'write');
  source.write(bytes);
  return bytes.length;
}
export function statStdin(): Stats {
  assertInput('fstat');
  const tty = descriptors().stdinIsTTY;
  return new Stats({
    isFile: false,
    isDirectory: false,
    size: 0,
    mtime: 0,
    atime: 0,
    nlink: 1,
    mode: (tty ? 0o20000 : 0o10000) | 0o600,
    metadata: { ino: 1, birthtime: 0, ctime: 0 },
  });
}
