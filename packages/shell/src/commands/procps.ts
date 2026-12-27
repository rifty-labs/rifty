/** `kill` as a program, `pgrep` and `pkill`: loaded by the first call and handed `parts`, as `timeout.ts` does. */
import { lazyCommand } from '../interruptible.ts';
import { bashSignal, sendSignal, takeSignal } from '../job-builtins.ts';
import type { ShellProcesses } from '../processes.ts';
import type { ShellCommand } from '../types.ts';
import { getopt } from './_getopt.ts';
import { PatternError, parsePattern } from './_posix-regex.ts';
import { lineMatcher } from './_regex-match.ts';

const parts = {
  PatternError,
  bashSignal,
  getopt,
  lineMatcher,
  parsePattern,
  sendSignal,
  takeSignal,
};
export type ProcpsParts = typeof parts;

export function killCmd(processes: ShellProcesses): ShellCommand {
  return lazyCommand(async () => (await import('./_kill.ts')).kill(processes, parts));
}

export function pgrepCmd(name: 'pgrep' | 'pkill', processes: ShellProcesses): ShellCommand {
  return lazyCommand(async () => (await import('./_pgrep.ts')).pgrep(name, processes, parts));
}
