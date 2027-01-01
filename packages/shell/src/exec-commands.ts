/**
 * This machine's exec for `child_process` (ADR-0595): a name found as `execvp` finds it, a file
 * started by its `#!` line (executable-file.ts), the runtime's own programs. What reaches the
 * shell (`/bin/sh`, a sh file, a command of sh such as `ls`) is the `ShellPart`'s answer: the
 * shell's (child-commands.ts) or, in a sandbox without it, a refusal naming the capability. Of
 * the shell this module imports only its command names (command-names.ts), to tell a command of sh
 * from a missing file. Types match runtime-js's structurally.
 */

import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { syncMirror } from '@riftydev/vfs/internal';
import { SHELL_RUN_PROGRAM_NAMES } from './command-names.ts';
import { DEFAULT_PATH, envMissMessage, programDirName, startFile } from './executable-file.ts';
import type { ShellProcesses } from './processes.ts';
import { physicalCwd, reach, spellings } from './program-dirs.ts';
import type {
  ForegroundSignals,
  Outputs,
  StdinReader,
  TerminalInput,
  TerminalResizeSource,
} from './types.ts';

/** `exec` in a process of the shell's own: this program takes it. */
export class Replaced {
  constructor(
    readonly program: ChildCommandFound,
    readonly argv: readonly string[],
    readonly at: { readonly cwd: string; readonly env: Readonly<Record<string, string>> },
  ) {}
}

export interface ChildCommandOutput {
  write(chunk: Uint8Array | string): void;
}

/** One process's stdio, cwd, env and kill signal. */
export interface ChildCommandStdio {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin?: StdinReader;
  readonly stdout: ChildCommandOutput;
  readonly stderr: ChildCommandOutput;
  readonly signal?: AbortSignal;
  /** Where a program it starts takes signals sent to its whole tree (`timeout`). */
  readonly foreground?: Pick<ForegroundSignals, 'join'>;
  /** `exec`: the program stands for this process from its start on, signals and status. */
  readonly replaces?: boolean;
  /** The machine's process it is a child of (a command's, {@link ChildCommandIo.command}); absent: this one. */
  readonly parent?: number;
  /** stdout is the terminal (ADR-0619): its size. */
  readonly terminal?: TerminalResizeSource;
  /** stderr is the terminal. */
  readonly stderrIsTTY?: boolean;
  /** As the stage's `ctx.outputs`. */
  readonly outputs?: Outputs;
  /** stdin is the terminal (ADR-0619): its mode, as the stage's `ctx.terminalInput`. */
  readonly terminalInput?: TerminalInput;
}

export type ChildCommandExit =
  | { readonly code: number; readonly signal: null }
  | { readonly code: null; readonly signal: string };

export interface ChildCommandIo extends ChildCommandStdio {
  /** The process the program is. */
  readonly pid?: number;
  readonly listenInt?: (listener: (() => void) | undefined) => void;
  /** INT is ignored where it starts. */
  readonly deaf?: boolean;
  /** What makes a command a process of the machine (ShellProcesses `command`). */
  readonly command?: ShellProcesses['command'];
  /** Start `file <argv>` as a child of this process, as it found it (`found`: no search again); resolves its exit. */
  spawn(
    file: string,
    argv: readonly string[],
    found: ChildCommandFound,
    stdio: ChildCommandStdio,
  ): Promise<ChildCommandExit>;
  /** This machine's programs the runtime itself provides (`ps`): a shell runs them by name. */
  readonly programs: readonly string[];
}

export type ChildCommandProgram = (io: ChildCommandIo) => Promise<ChildCommandExit>;

export type ChildCommandLookup =
  | { readonly kind: 'program'; readonly run: ChildCommandProgram }
  /** A `#!…node` file: `node <argv>` (the file as written) in `cwd`, the physical dir (getcwd). */
  | { readonly kind: 'node'; readonly argv: readonly string[]; readonly cwd: string }
  /** `sh <file> <args>` (ADR-0618): the host's sh process runs the checked file; `run`: a host without one. */
  | { readonly kind: 'sh'; readonly argv: readonly string[]; readonly run: ChildCommandProgram }
  /** One of `at.programs` (the runtime's own), found in a program dir: the runtime runs it. */
  | { readonly kind: 'machine'; readonly name: string }
  | { readonly kind: 'error'; readonly code: 'ENOENT' | 'EACCES' }
  | { readonly kind: 'refusal'; readonly error: Error };

/** A child its parent program already found: it starts as is. */
export type ChildCommandFound = Exclude<ChildCommandLookup, { readonly kind: 'refusal' }>;

export interface ChildCommandExecutor {
  lookup(
    file: string,
    args: readonly string[],
    at: {
      readonly cwd: string;
      readonly env: Readonly<Record<string, string>>;
      readonly programs: readonly string[];
      /** What the program sees as its name (`$0`, a node file's `argv[1]`) when not `file` itself. */
      readonly argv0?: string;
    },
  ): ChildCommandLookup;
}

export type LookupAt = Parameters<ChildCommandExecutor['lookup']>[2];

/** What the executor answers where it reaches the shell. */
export interface ShellPart {
  /** `/bin/sh` or `/usr/bin/sh` with `args`; `name` is its `$0`. */
  sh(
    name: string,
    fs: FsSync,
    args: readonly string[],
    at: LookupAt,
    bash?: string,
  ): ChildCommandLookup;
  /** A file started as `sh <argv>` (`#!/bin/sh`, no `#!`, `#!/usr/bin/env sh`). */
  shFile(argv: readonly string[]): ChildCommandLookup;
  /** `ls`, `git`, `env` … in a program dir, or as env's program: a command of sh, no file. */
  command(name: string, args: readonly string[]): ChildCommandLookup;
}

export interface ExecCommandOptions {
  /** The namespace commands run in; the ambient sync mirror when omitted. */
  readonly fileSystem?: () => FsSync;
  /** `npx` is the npm image's, not sh's command. */
  readonly externalNpx?: () => boolean;
  /** Programs found by name that are `node <file>` with no file there: name → the file node is given. */
  readonly nodePrograms?: () => Readonly<Record<string, string>>;
}

/** An interpreter form rifty cannot run (`startFile`'s throw) as the lookup's refusal. */
function refused<T>(start: () => T): T | Extract<ChildCommandLookup, { kind: 'refusal' }> {
  try {
    return start();
  } catch (error) {
    if (error instanceof NotImplementedError) return { kind: 'refusal', error };
    throw error;
  }
}

/** `spelling`: the pathname as written; `startFile` builds the argv from it (Decision 167). */
function fileLookup(
  fs: FsSync,
  path: string,
  spelling: string,
  argv0: string,
  args: readonly string[],
  at: LookupAt,
  externalNpx: boolean,
  shell: ShellPart,
): ChildCommandLookup | 'EACCES' {
  const started = refused(() => startFile(fs, { path, spelled: spelling }, args, at, externalNpx));
  switch (started.kind) {
    case 'denied':
      return 'EACCES';
    case 'refusal':
      return started;
    case 'sh':
      return shell.shFile(started.argv);
    case 'bash':
      return shell.sh(argv0, fs, started.argv, at, started.path);
    case 'sh-words':
      return shell.sh(started.name, fs, started.argv, at);
    case 'node':
      return {
        kind: 'node',
        argv: [...started.options, ...started.argv],
        cwd: physicalCwd(fs, at.cwd),
      };
    case 'env-miss':
      return {
        kind: 'program',
        run: async (io) => {
          io.stderr.write(envMissMessage(started.program, started.denied));
          return { code: started.denied ? 126 : 127, signal: null };
        },
      };
    case 'no-interpreter':
      return { kind: 'error', code: 'ENOENT' };
    case 'shell-command':
      return shell.command(started.program, started.argv);
  }
}

/**
 * A name found in a program dir (no file there): the runtime's own program,
 * a command of sh, or nothing (`null`: the search goes on).
 */
function programLookup(
  name: string,
  args: readonly string[],
  programs: readonly string[],
  shell: ShellPart,
): ChildCommandLookup | null {
  if (programs.includes(name)) return { kind: 'machine', name };
  return SHELL_RUN_PROGRAM_NAMES.has(name) ? shell.command(name, args) : null;
}

export function nodeProgram(
  programs: Readonly<Record<string, string>> | undefined,
  name: string,
): string | undefined {
  return programs !== undefined && Object.hasOwn(programs, name) ? programs[name] : undefined;
}

/** The executor over `shell`'s answers. */
export function execCommands(
  shell: ShellPart,
  options: ExecCommandOptions = {},
): ChildCommandExecutor {
  const fileSystem = options.fileSystem;
  return {
    lookup(file, args, at) {
      const externalNpx = options.externalNpx?.() ?? false;
      const fs = fileSystem?.() ?? syncMirror();
      const programAt = (name: string): ChildCommandLookup | null => {
        const entry = nodeProgram(options.nodePrograms?.(), name);
        if (entry !== undefined)
          return { kind: 'node', argv: [entry, ...args], cwd: physicalCwd(fs, at.cwd) };
        return name === 'npx' && externalNpx ? null : programLookup(name, args, at.programs, shell);
      };
      // What `spelled` reaches as execve walks it: a file, sh, a program dir's program, or EACCES.
      const start = (spelled: string): ChildCommandLookup | 'EACCES' | null => {
        const reached = reach(fs, at.cwd, spelled);
        const path = 'path' in reached ? reached.path : undefined;
        if (reached.kind === 'file')
          return fileLookup(
            fs,
            path!,
            at.argv0 ?? spelled,
            at.argv0 ?? file,
            args,
            at,
            externalNpx,
            shell,
          );
        if (reached.kind !== 'missing') return 'EACCES';
        // sh's `$0` is its argv[0], the name the caller gave.
        const program = path && programDirName(path);
        if (program === 'sh' || program === 'bash')
          return shell.sh(at.argv0 ?? file, fs, args, at, program === 'bash' ? path : undefined);
        return (program && programAt(program)) || null;
      };
      if (file.includes('/')) {
        const found = start(file);
        return found === 'EACCES' || found === null
          ? { kind: 'error', code: found ?? 'ENOENT' }
          : found;
      }
      let denied = false;
      // execvp, in PATH order, each candidate spelled `entry/file` (sh's `$0`, as Node passes it).
      for (const spelled of spellings(file, at.env.PATH ?? DEFAULT_PATH)) {
        const found = start(spelled);
        // A non-file is remembered (EACCES); an `execve` ENOENT (an interpreter this machine lacks) goes on.
        if (found === 'EACCES') denied = true;
        else if (found !== null && found.kind !== 'error') return found;
      }
      return { kind: 'error', code: denied ? 'EACCES' : 'ENOENT' };
    },
  };
}

const ABSENT = "the shell is not in this sandbox: add the 'shell' capability";

/** Where the stock executor reaches the shell, a sandbox without it refuses (ADR-0621 §3). */
function shellAbsent(feature: string, detail: string): ChildCommandLookup {
  return { kind: 'refusal', error: new NotImplementedError(feature, detail) };
}

/**
 * With the shell added, what stock still refuses stays refused: sh invocations it lacks
 * (sh-invocation.ts). The text says so, deferring to stock's refusal rather than listing its
 * cases. Texts built inside functions: a top-level template is kept by the bundler where this is
 * unused (stock).
 */
function shAbsent(): ChildCommandLookup {
  return shellAbsent(
    'sh',
    `${ABSENT} (with it, sh answers as in the stock sandbox, which refuses some sh invocations)`,
  );
}

function commandAbsent(name: string): ChildCommandLookup {
  return shellAbsent(
    'child_process.spawn.shell-command',
    `'${name}' is a command of rifty's sh, and ${ABSENT}`,
  );
}

const NO_SHELL: ShellPart = {
  sh: (_name, _fs, _args, _at, bash) => (bash ? commandAbsent('bash') : shAbsent()),
  shFile: shAbsent,
  command: commandAbsent,
};

/** The executor of a sandbox without the shell: exec of a file as with it; `sh` and its commands refused. */
export function createExecChildCommands(options: ExecCommandOptions = {}): ChildCommandExecutor {
  return execCommands(NO_SHELL, options);
}
