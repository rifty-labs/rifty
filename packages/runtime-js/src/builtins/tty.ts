/**
 * Node-compatible `node:tty` (ADR-0619). A process's stdio is a TTY only when
 * the Workbench terminal stands behind it; its streams are instances of these
 * classes, built over the process's own stream core.
 */
import { type Duplex, loadBuiltin } from '@riftydev/io';
import { publicNodeProcess } from './process-public.ts';
import { TTY_FDS, ttyClasses } from './tty-classes.ts';

function isatty(fd: unknown): boolean {
  if (!Number.isInteger(fd) || (fd as number) < 0 || (fd as number) > 2) return false;
  const fds = (publicNodeProcess() as { [TTY_FDS]?: readonly boolean[] })[TTY_FDS];
  return fds?.[fd as number] === true;
}

/** Over the realm's `node:stream` core, the one its stdio streams are built on. */
export default function ttyModule(): object {
  const stream = loadBuiltin('stream') as { Duplex: typeof Duplex } | null;
  if (!stream) throw new Error('node:tty needs node:stream registered first');
  const { ReadStream, WriteStream } = ttyClasses(stream.Duplex);
  return { isatty, ReadStream, WriteStream };
}
