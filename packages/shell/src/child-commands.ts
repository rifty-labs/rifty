/**
 * This machine's programs for `child_process` (ADR-0595): `sh` is this shell,
 * every other name is a file found as `execvp` finds it and run by its `#!`
 * line (executable-file.ts). A host installs the result into runtime-js
 * (`installChildCommandExecutor`); the types here match it structurally, so
 * the shell does not import runtime-js. `Shell` itself loads on the first
 * `sh` run: a guest that never starts a shell never loads its commands.
 */

import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { syncMirror } from '@riftydev/vfs/internal';
import { SHELL_RUN_PROGRAM_NAMES } from './command-names.ts';
import {
  DEFAULT_PATH,
  envMissMessage,
  openShFile,
  programDirName,
  startFile,
} from './executable-file.ts';
import { physicalCwd, reach, spellings } from './program-dirs.ts';
import type { runScriptFile as RunScriptFile, ScriptEnd } from './script-execution.ts';
import { ScriptSyntaxError } from './script-syntax.ts';
import { parseShInvocation } from './sh-invocation.ts';
import type {
  CommandContext,
  ProcessExit,
  StdinReader,
  TerminalInput,
  TerminalResizeSource,
} from './types.ts';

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
  /** stdout is the terminal (ADR-0619): its size. fd 2 is never redirected: sh's own. */
  readonly terminal?: TerminalResizeSource;
  /** stdin is the terminal (ADR-0619): its mode, as the stage's `ctx.terminalInput`. */
  readonly terminalInput?: TerminalInput;
}

export type ChildCommandExit =
  | { readonly code: number; readonly signal: null }
  | { readonly code: null; readonly signal: string };

export interface ChildCommandIo extends ChildCommandStdio {
  /** Start `file <argv>` as a child of this process, as it found it (`found`: no search again); resolves its exit. */
  spawn(
    file: string,
    argv: readonly string[],
    found: ChildCommandFound,
    stdio: ChildCommandStdio,
  ): Promise<ChildCommandExit>;
  /** This machine's programs the runtime itself provides (`ps`, `kill`, node's path): a shell runs them by name. */
  readonly programs: readonly string[];
}

export type ChildCommandProgram = (io: ChildCommandIo) => Promise<ChildCommandExit>;

export type ChildCommandLookup =
  | { readonly kind: 'program'; readonly run: ChildCommandProgram }
  /** A `#!…node` file: `node <argv>` (the file as written) in `cwd`, the physical dir (getcwd). */
  | { readonly kind: 'node'; readonly argv: readonly string[]; readonly cwd: string }
  /** `sh <file> <args>` (ADR-0618): the host's sh process runs the preflighted file; `argv[0]` is `$0`. */
  | { readonly kind: 'sh'; readonly argv: readonly string[] }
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

export interface ShellChildCommandOptions {
  /** The namespace commands run in; the ambient sync mirror when omitted. */
  readonly fileSystem?: () => FsSync;
  readonly assertCommand?: (name: string) => void;
  readonly externalNpx?: () => boolean;
}

const SH_PATHS = new Set(['/bin/sh', '/usr/bin/sh']);
const SIGNAL_NUMBERS: Readonly<Record<string, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGUSR1: 10,
  SIGUSR2: 12,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
};

/** A child's exit as the shell sees it: signals it cannot carry become `128 + n` (POSIX). */
function shellExit(exit: ChildCommandExit): ProcessExit {
  if (exit.signal === null || exit.signal === 'SIGINT' || exit.signal === 'SIGTERM') {
    return exit as ProcessExit;
  }
  const number = SIGNAL_NUMBERS[exit.signal];
  if (number === undefined) throw new Error(`unknown child signal ${exit.signal}`);
  return { code: 128 + number, signal: null };
}

function stdioOf(ctx: CommandContext): ChildCommandStdio {
  return {
    cwd: ctx.cwd,
    env: ctx.env,
    ...(ctx.stdin === undefined ? {} : { stdin: ctx.stdin }),
    stdout: ctx.stdout,
    stderr: ctx.stderr,
    ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
    ...(ctx.isTTY && ctx.terminal ? { terminal: ctx.terminal } : {}),
    ...(ctx.terminalInput ? { terminalInput: ctx.terminalInput } : {}),
  };
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** `sh -c <line>`: the line runs in a fresh Shell with this process's cwd, env and stdio; `argv0` is `$0`. */
function shellProgram(line: string | undefined, argv0: string, options: ShellChildCommandOptions) {
  const { fileSystem, externalNpx, assertCommand } = options;
  return async (io: ChildCommandIo): Promise<ChildCommandExit> => {
    if (line === undefined) {
      io.stderr.write('sh: 0: -c requires an argument\n');
      return { code: 2, signal: null };
    }
    const { Shell } = await import('./shell.ts');
    const shell = new Shell({
      cwd: io.cwd,
      env: { ...io.env },
      ...(fileSystem === undefined ? {} : { fileSystem: fileSystem() }),
      // A background job would outlive this sh; the kernel ends sh's tree with it.
      allowBackground: false,
      binSh: true,
      shName: argv0,
      externalNpx: externalNpx?.(),
      assertCommand,
      execBin: async (path, argv, ctx) => {
        const args = [path, ...argv];
        const cwd = physicalCwd(fileSystem?.() ?? syncMirror(), ctx.cwd); // getcwd's
        const found = { kind: 'node', argv: args, cwd } as const;
        return shellExit(await io.spawn('node', args, found, stdioOf({ ...ctx, cwd })));
      },
      execSh: async (path, argv, ctx) => {
        const args = [path, ...argv];
        return shellExit(await io.spawn('sh', args, { kind: 'sh', argv: args }, stdioOf(ctx)));
      },
    });
    // What this sh found starts as found: `sh` is this machine's sh again, `$0` its argv[0].
    for (const name of ['node', 'sh', ...io.programs]) {
      shell.registerCommand(name, async (argv, ctx) => {
        const at = { cwd: ctx.cwd, env: ctx.env, programs: io.programs };
        const fs = fileSystem?.() ?? syncMirror();
        const found: ChildCommandLookup =
          name === 'sh'
            ? shellLookup(ctx.argv0 ?? name, fs, argv, at, options)
            : { kind: 'machine', name };
        if (found.kind === 'refusal') throw found.error;
        return shellExit(await io.spawn(name, argv, found, stdioOf(ctx)));
      });
    }
    try {
      const result = await shell.run(line, {
        ...(io.signal === undefined ? {} : { signal: io.signal }),
        ...(io.stdin === undefined ? {} : { stdin: io.stdin }),
        ...(io.terminal ? { isTTY: true, terminal: io.terminal, ...io.terminal.current() } : {}),
        ...(io.terminalInput ? { terminalInput: io.terminalInput } : {}),
        onOutput: (bytes, stream) => (stream === 'stdout' ? io.stdout : io.stderr).write(bytes),
        awaitAbortSettlement: true,
      });
      return result.exit;
    } catch (error) {
      // As the terminal reports a line it cannot run: loud, status 1.
      io.stderr.write(`sh: ${message(error)}\n`);
      return { code: 1, signal: null };
    } finally {
      await shell.dispose();
    }
  };
}

/** The one start of this machine's sh: its options parsed once, a line or a file. */
function shellLookup(
  name: string,
  fs: FsSync,
  args: readonly string[],
  at: Parameters<ChildCommandExecutor['lookup']>[2],
  options: ShellChildCommandOptions,
): ChildCommandLookup {
  return checked((): ChildCommandLookup => {
    const invocation = parseShInvocation(args);
    if (invocation.kind === 'line')
      return { kind: 'program', run: shellProgram(invocation.line, name, options) };
    const failed = openShFile(fs, name, invocation.file, at.cwd);
    if (failed === undefined) return { kind: 'sh', argv: [invocation.file, ...invocation.args] };
    return {
      kind: 'program',
      run: async (io) => {
        io.stderr.write(failed.message);
        return { code: failed.code, signal: null };
      },
    };
  });
}

/** A preflight refusal (unsupported or invalid sh) as the lookup's refusal. */
function checked<T>(lookup: () => T): T | Extract<ChildCommandLookup, { kind: 'refusal' }> {
  try {
    return lookup();
  } catch (error) {
    if (error instanceof NotImplementedError || error instanceof ScriptSyntaxError)
      return { kind: 'refusal', error };
    throw error;
  }
}

/** `spelling`: the pathname as written; `startFile` builds the argv from it (Decision 167). */
function fileLookup(
  fs: FsSync,
  path: string,
  spelling: string,
  args: readonly string[],
  at: Parameters<ChildCommandExecutor['lookup']>[2],
  externalNpx: boolean,
): ChildCommandLookup {
  const started = checked(() => startFile(fs, { path, spelled: spelling }, args, at, externalNpx));
  switch (started.kind) {
    case 'refusal':
      return started;
    case 'sh':
      return { kind: 'sh', argv: started.argv };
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
      return shellCommandRefusal(started.program);
  }
}

/**
 * `ls`, `git`, `env` … in a program directory: the shell's own commands, not
 * files — ENOENT would tell a tool the machine lacks them, while `sh -c` runs them.
 */
function shellCommandRefusal(name: string): ChildCommandLookup {
  return {
    kind: 'refusal',
    error: new NotImplementedError(
      'child_process.spawn.shell-command',
      `'${name}' is a command of rifty's sh, not a program file; run it through sh -c (exec, shell: true)`,
    ),
  };
}

/**
 * A name found in a program dir (no file there): the runtime's own program,
 * a shell command's refusal, or nothing (`null`: the search goes on).
 */
function programLookup(name: string, programs: readonly string[]): ChildCommandLookup | null {
  if (programs.includes(name)) return { kind: 'machine', name };
  return SHELL_RUN_PROGRAM_NAMES.has(name) ? shellCommandRefusal(name) : null;
}

/**
 * What a script's `exec` becomes (ADR-0618): what runs is where the executor reached it (a file,
 * this machine's `node`/`sh`; `lookup` of that path, no search); `end.file` only what it sees.
 */
export function execTarget(
  end: Extract<ScriptEnd, { kind: 'exec' }>,
  lookup: (file: string, argv: readonly string[], argv0: string) => ChildCommandLookup,
): ChildCommandLookup {
  return lookup(end.target, end.argv, end.file);
}

/** Run a sh file in this process (ADR-0618); the executor loads on first use. */
export async function runShFile(...args: Parameters<typeof RunScriptFile>): Promise<ScriptEnd> {
  return (await import('./script-execution.ts')).runScriptFile(...args);
}

/** The executor a host installs into runtime-js. */
export function createShellChildCommands(
  options: ShellChildCommandOptions = {},
): ChildCommandExecutor {
  const fileSystem = options.fileSystem;
  return {
    lookup(file, args, at) {
      const externalNpx = options.externalNpx?.() ?? false;
      const programAt = (name: string) =>
        name === 'npx' && externalNpx ? null : programLookup(name, at.programs);
      const fs = fileSystem?.() ?? syncMirror();
      // What `spelled` reaches as execve walks it: a file, sh, a program dir's program, or EACCES.
      const start = (spelled: string): ChildCommandLookup | 'EACCES' | null => {
        const reached = reach(fs, at.cwd, spelled);
        const path = 'path' in reached ? reached.path : undefined;
        if (reached.kind === 'file')
          return fileLookup(fs, path!, at.argv0 ?? spelled, args, at, externalNpx);
        if (reached.kind !== 'missing') return 'EACCES';
        // sh's `$0` is its argv[0], the name the caller gave.
        if (path && SH_PATHS.has(path)) return shellLookup(at.argv0 ?? file, fs, args, at, options);
        const program = path && programDirName(path);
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
