import { NotImplementedError, type StdinState } from '@riftydev/io';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import { fsError } from './fs-errors.ts';
import { READ_RANGE, checkedSliceBounds, readPositionOf } from './fs-read-arguments.ts';
import { Stats } from './fs-stats.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { runNodeCallback } from './node-callback.ts';
import { publicNodeProcess } from './process-public.ts';
import { bytesOf } from './view-bytes.ts';

import {
  NULL_DEVICE,
  PIPE,
  PROCESS_FDS,
  type ProcessFdSources,
  type StdinFdSource,
  TTY,
  outputsOf,
  terminalInputWriter,
} from './stdio-fd-source.ts';
import { TTY_FDS } from './tty-classes.ts';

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
  buffer: ArrayBufferView | typeof READ_RANGE,
  offset: number,
  length: number,
  position: number | null,
): number | Uint8Array {
  const source = assertInput('read');
  if (position !== null) throw fsError('ESPIPE', undefined, 'read');
  const bytes = source.readSync(length);
  if (buffer === READ_RANGE) return bytes;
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
  const tty = (publicNodeProcess() as { [TTY_FDS]?: readonly boolean[] })[TTY_FDS]?.[0];
  return streamStats(tty ? TTY : PIPE, 1);
}
/** `fs.fstat` of fd 1 or 2. */
export function statOutput(fd: 1 | 2): Stats {
  const source = fd === 1 ? descriptors().stdout : descriptors().stderr;
  if (!source || source.closed) throw fsError('EBADF', undefined, 'fstat');
  const on = outputsOf(publicNodeProcess())[fd - 1];
  if (on === NULL_DEVICE)
    return Object.assign(streamStats(0o20666, 5), { uid: 0, gid: 0, rdev: 0x103 });
  if (on && typeof on === 'number') return streamStats(on, on === TTY ? 1 : fd + 1);
  const file = typeof on === 'object' && syncMirror().statSyncOrNull(on[0]);
  if (!file || file.metadata?.ino !== on[1])
    throw new NotImplementedError('fs.fstat', `fd ${fd}: unknown here, or its file was renamed`);
  return new Stats(file);
}
function streamStats(mode: number, ino: number): Stats {
  return new Stats({
    isFile: false,
    isDirectory: false,
    size: 0,
    mtime: 0,
    atime: 0,
    nlink: 1,
    mode,
    metadata: { ino, birthtime: 0, ctime: 0 },
  });
}
