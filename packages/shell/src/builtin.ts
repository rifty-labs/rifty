/** What a builtin of a line is given, and how its options are read. */
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { OPTIONS, optionsOf, spec } from './builtin-options.ts';
import { type Fds, writerOf } from './fds.ts';
import type { ShellProcesses } from './processes.ts';
import type { Command, Dialect, Program, Redirect, Source, Word } from './script-tree.ts';
import { Exit, type State } from './shell-state.ts';
import type { ShellCommandResult } from './types.ts';

/** One command, expanded, its descriptors open. */
export interface Call {
  readonly name: string;
  readonly args: readonly string[];
  readonly state: State;
  readonly fds: Fds;
  /** The command's own assignments: a builtin's go with it, but those `export` takes out. */
  readonly assigned: Map<string, string>;
  /** The shell's exported variables and `assigned`. */
  readonly env: Record<string, string>;
  /** The `PATH` it is found on. */
  readonly search: string | undefined;
  /** `command -p`: there only, not in the project's `node_modules/.bin`. */
  readonly standard?: true;
  /** Before a diagnostic that names no shell: the line of the file `.` reads, else nothing. */
  readonly where: string;
  /** The shell's own diagnostic about it. */
  report(message: string): void;
  /** `exec`: the command's descriptors are the shell's from here. */
  keep(): void;
  /** A variable's or a parameter's value. */
  value(name: string): string | undefined;
  /** A subscript given as text, read as `$((…))` is (`unset 'a[$i]'`). */
  index(text: string): Promise<bigint>;
  /** `eval`, `.`: runs the text as if it stood here; one that is no syntax does not, and ends a dash. */
  evaluate(source: Source): Promise<void>;
}

export interface RunnerHost {
  readonly dialect: Dialect;
  /** `$0`, and the name in the shell's own diagnostics. */
  readonly name: string;
  readonly fs: FsSync;
  readonly guard?: VfsMutationGuard;
  /** `path` is a program of this machine without a file. */
  program(path: string): boolean;
  /** Its assignments stay in the shell; a failed redirect of it ends a dash. */
  special(name: string): boolean;
  /** Throws for a command that may not run; none of its effects happened. */
  check(name: string, args: readonly string[]): void;
  run(call: Call): Promise<ShellCommandResult>;
  /** `call` runs the shell's own command of that name now. */
  runsOwn?(call: Call): boolean;
  /** Reads the text `eval` and `.` run. */
  parse?(source: Source): { readonly program: Program; readonly warnings: readonly string[] };
  /** Reads `PS4`. */
  parsePrompt?(text: string): Word;
  /** Starts `body &`; the shell goes on. */
  background?(
    job: Extract<Command, { kind: 'background' }>,
    state: State,
    fds: Fds,
    /** The shell itself started it, not a subshell or a pipeline's stage. */
    main: boolean,
    source: Source,
  ): void;
  /** A command's redirects are made: `fds` is what it holds from here. */
  redirected?(redirects: readonly Redirect[], fds: Fds): void;
  /** A pipe is read once the jobs writing to it ended too. Throws once the run is cancelled. */
  wait?(jobs: readonly Promise<void>[]): Promise<unknown>;
  /** Throws once the run is cancelled. */
  checkpoint?(): void;
  /** Ends the shell's own reads. */
  readonly signal: AbortSignal;
  readonly last?: boolean;
  readonly bashProgram?: boolean;
  readonly bashFile?: boolean;
  /** A login bash's file, opened after its profiles; parsed knowing the names they surely gave. */
  readonly opens?: NonNullable<import('./bash-program.ts').BashStart['opens']> &
    Required<Pick<RunnerHost, 'parse'>>;
}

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
