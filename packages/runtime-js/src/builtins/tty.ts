/**
 * Node-compatible `node:tty` (ADR-0619). A process's stdio is a TTY only when
 * the Workbench terminal stands behind it; its streams are instances of these
 * classes, built over the process's own stream core.
 */
import { publicNodeProcess } from './process-public.ts';
import { processStreams } from './process-streams.ts';
import { TTY_FDS, ttyClasses } from './tty-classes.ts';

function isatty(fd: unknown): boolean {
  if (!Number.isInteger(fd) || (fd as number) < 0 || (fd as number) > 2) return false;
  const fds = (publicNodeProcess() as { [TTY_FDS]?: readonly boolean[] })[TTY_FDS];
  return fds?.[fd as number] === true;
}

export default function ttyModule(): object {
  const { ReadStream, WriteStream } = ttyClasses(processStreams(publicNodeProcess()).Duplex);
  return { isatty, ReadStream, WriteStream };
}
