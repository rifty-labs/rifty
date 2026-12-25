/** What a builtin of a line is given, and how its options are read. */
import type { FsSync } from '@riftydev/vfs';
import { OPTIONS, optionsOf, spec } from './builtin-options.ts';
import { writerOf } from './fds.ts';
import type { ShellProcesses } from './processes.ts';
import type { Call } from './runner.ts';
import { Exit } from './shell-state.ts';
import type { ShellCommandResult } from './types.ts';

export interface BuiltinHost {
  readonly bash: boolean;
  readonly fs: FsSync;
  readonly signal: AbortSignal;
  readonly processes: ShellProcesses;
  /** An interactive shell, not a subshell of it: it tells of its jobs. */
  readonly notices: boolean;
  /** Ctrl+C ends the wait, and the line. */
  wait<T>(work: Promise<T>): Promise<T>;
  /** Runs `command`'s operand. */
  run(call: Call): Promise<ShellCommandResult>;
  /** What `command -v` prints for a name that runs. */
  find(name: string, call: Call): string | undefined;
  /** Runs `exec`'s program: its exit, or the status of there being none, the diagnostic written. */
  exec(call: Call): Promise<ShellCommandResult>;
  /** `path` is a program of this machine without a file. */
  program(path: string): boolean;
}
type Result = ShellCommandResult | Promise<ShellCommandResult>;
export type Builtin = (call: Call, host: BuiltinHost) => Result;

/** The options read, or the status of a wrong one, its diagnostic written. */
export function parse(
  { name, args, report, fds }: Call,
  bash: boolean,
): { flags: ReadonlyMap<string, string>; rest: readonly string[] } | number {
  const { options, rest } = optionsOf(name, args, bash);
  const { runs, lacks } = spec(name, bash);
  const flags = new Map<string, string>();
  for (const { letter, on, value } of options) {
    const known = letter !== ':' && `${runs}${lacks}`.includes(letter);
    if (known && (value !== undefined || !`${runs}${lacks}`.includes(`${letter}:`))) {
      flags.set(letter, value ?? '');
      continue;
    }
    if (!bash) {
      report(
        `${name}: ${known ? 'No arg for' : 'Illegal option'} -${letter}${known ? ' option' : ''}`,
      );
      if (name === 'export' || name === 'unset') throw new Exit(2, false);
      return 2;
    }
    report(
      `${name}: ${on ? '-' : '+'}${letter}: ${known ? 'option requires an argument' : 'invalid option'}`,
    );
    writerOf(fds, 2).write(`${name}: usage: ${OPTIONS[name]!.usage}\n`);
    return 2;
  }
  return { flags, rest: args.slice(rest) };
}
