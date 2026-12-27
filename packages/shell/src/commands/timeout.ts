/**
 * `timeout`, loaded by its first call (`_timeout.ts`). That file is handed what the start has loaded
 * already: importing it would move those modules to chunks of their own, which costs the start more
 * than `timeout` itself.
 */
import { eitherSignal } from '../abort-race.ts';
import { quoteName } from '../executable-file.ts';
import { untilClosed } from '../fds.ts';
import { interruptible, lazyCommand } from '../interruptible.ts';
import { ShellCommandLifecycleError } from '../lifecycle-error.ts';
import { IGNORED } from '../processes.ts';
import type { ShellCommand } from '../types.ts';
import { after, parseDuration } from './_duration.ts';
import { getopt, tryHelp } from './_getopt.ts';
import { type EnvPrograms, findProgram } from './env.ts';

const parts = {
  IGNORED,
  ShellCommandLifecycleError,
  after,
  eitherSignal,
  findProgram,
  getopt,
  interruptible,
  parseDuration,
  quoteName,
  tryHelp,
  untilClosed,
};
export type TimeoutParts = typeof parts;

export function timeoutCmd(programs: EnvPrograms): ShellCommand {
  return lazyCommand(async () => (await import('./_timeout.ts')).timeout(programs, parts));
}
