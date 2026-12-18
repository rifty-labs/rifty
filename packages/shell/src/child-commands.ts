/**
 * This machine's programs for `child_process` (ADR-0595): `sh` is this shell,
 * every other name is a file found as `execvp` finds it and run by its `#!`
 * line (executable-file.ts). A host installs the result into runtime-js
 * (`installChildCommandExecutor`); the types here match it structurally, so
 * the shell does not import runtime-js. `Shell` itself loads on the first
 * `sh` run: a guest that never starts a shell never loads its commands.
 */

import { NotImplementedError } from '@riftydev/io';
import { type FsSync, isAbsolute, joinPath, normalizePath, syncMirror } from '@riftydev/vfs';
import { SHELL_RUN_PROGRAM_NAMES } from './command-names.ts';
import {
  DEFAULT_PATH,
  checkShFile,
  envMissMessage,
  isProgramDir,
  pathDirectories,
  programDirName,
  startFile,
} from './executable-file.ts';
import { SIGNAL_NUMBERS } from './script-commands.ts';
import type { runScriptFile as RunScriptFile, ScriptEnd } from './script-execution.ts';
import { ScriptSyntaxError } from './script-syntax.ts';
import { parseShInvocation } from './sh-invocation.ts';
import type { CommandContext, ProcessExit, StdinReader } from './types.ts';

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
}

export type ChildCommandExit =
  | { readonly code: number; readonly signal: null }
  | { readonly code: null; readonly signal: string };

export interface ChildCommandIo extends ChildCommandStdio {
  /** Start `file <argv>` (`node`, or one of `programs`) as a child of this process; resolves its exit. */
  spawn(file: string, argv: readonly string[], stdio: ChildCommandStdio): Promise<ChildCommandExit>;
  /** This machine's programs the runtime itself provides (`ps`, `kill`, node's path): a shell runs them by name. */
  readonly programs: readonly string[];
}

export type ChildCommandProgram = (io: ChildCommandIo) => Promise<ChildCommandExit>;

export type ChildCommandLookup =
  | { readonly kind: 'program'; readonly run: ChildCommandProgram }
  /** A `#!…node` file: `node <argv>` replaces the lookup, one process as Node's `execve`. */
  | { readonly kind: 'node'; readonly argv: readonly string[] }
  /** `sh <file> <args>` (ADR-0618): the host's sh process runs the preflighted file; `argv[0]` is `$0`. */
  | { readonly kind: 'sh'; readonly argv: readonly string[] }
  /** One of `at.programs` (the runtime's own), found in a program dir: the runtime runs it. */
  | { readonly kind: 'machine'; readonly name: string }
  | { readonly kind: 'error'; readonly code: 'ENOENT' | 'EACCES' }
  | { readonly kind: 'refusal'; readonly error: Error };

export interface ChildCommandExecutor {
  lookup(
    file: string,
    args: readonly string[],
    at: {
      readonly cwd: string;
      readonly env: Readonly<Record<string, string>>;
      readonly programs: readonly string[];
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

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : null;
}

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
  };
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** `sh -c <line>`: the line runs in a fresh Shell with this process's cwd, env and stdio. */
function shellProgram(
  line: string | undefined,
  { fileSystem, externalNpx, assertCommand }: ShellChildCommandOptions,
) {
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
      externalNpx: externalNpx?.(),
      assertCommand,
      execBin: async (path, argv, ctx) =>
        shellExit(await io.spawn('node', [path, ...argv], stdioOf(ctx))),
      execSh: async (path, argv, ctx) =>
        shellExit(await io.spawn('sh', [path, ...argv], stdioOf(ctx))),
    });
    // `sh` in the line is this machine's sh again (any form the executor runs or refuses by name).
    for (const name of ['node', 'sh', ...io.programs]) {
      shell.registerCommand(name, async (argv, ctx) =>
        shellExit(await io.spawn(name, argv, stdioOf(ctx))),
      );
    }
    try {
      const result = await shell.run(line, {
        ...(io.signal === undefined ? {} : { signal: io.signal }),
        ...(io.stdin === undefined ? {} : { stdin: io.stdin }),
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
  let invocation: ReturnType<typeof parseShInvocation> | undefined;
  const refused = checked(() => {
    invocation = parseShInvocation(args);
    return null;
  });
  if (invocation === undefined) return refused!;
  if (invocation.kind === 'line')
    return { kind: 'program', run: shellProgram(invocation.line, options) };
  const { file, args: rest } = invocation;
  // dash opens the file itself, `#!` a comment: no search; absent is status 2, a directory reads as empty.
  const path = normalizePath(isAbsolute(file) ? file : joinPath(at.cwd, file));
  const stat = statLookup(fs, path);
  if (stat !== 'file') {
    return {
      kind: 'program',
      run: async (io) => {
        if (stat === 'EACCES') return { code: 0, signal: null };
        io.stderr.write(`${name}: 0: cannot open ${file}: No such file\n`);
        return { code: 2, signal: null };
      },
    };
  }
  return checked(() => {
    checkShFile(path, fs.readFileBytesSync(path));
    return { kind: 'sh', argv: [file, ...rest] };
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

/** `spelling`: the path as execvp built it (sh's `$0`). */
function fileLookup(
  fs: FsSync,
  path: string,
  spelling: string,
  args: readonly string[],
  at: Parameters<ChildCommandExecutor['lookup']>[2],
  externalNpx: boolean,
): ChildCommandLookup {
  const started = checked(() => startFile(fs, path, args, at, externalNpx));
  switch (started.kind) {
    case 'refusal':
      return started;
    case 'sh': {
      // The file itself (not an interpreter file an env chain found) is `$0` as spelled.
      const [zero, ...rest] = started.argv;
      return { kind: 'sh', argv: [zero === path ? spelling : zero!, ...rest] };
    }
    case 'node':
      return { kind: 'node', argv: [...started.options, ...started.argv] };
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

/** Stat as `execve` sees it: a directory is EACCES, an absent path ENOENT. */
function statLookup(fs: FsSync, path: string): 'file' | 'ENOENT' | 'EACCES' {
  try {
    return fs.statSync(path).isFile ? 'file' : 'EACCES';
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'ENOENT';
    throw error;
  }
}

/**
 * A name found in a program dir (no file there): the runtime's own program,
 * a shell command's refusal, or nothing (`null`: the search goes on).
 */
function programLookup(name: string, programs: readonly string[]): ChildCommandLookup | null {
  if (programs.includes(name)) return { kind: 'machine', name };
  return SHELL_RUN_PROGRAM_NAMES.has(name) ? shellCommandRefusal(name) : null;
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
      if (file.includes('/')) {
        const path = normalizePath(isAbsolute(file) ? file : joinPath(at.cwd, file));
        if (SH_PATHS.has(path)) return shellLookup(file, fs, args, at, options);
        const stat = statLookup(fs, path);
        if (stat === 'file') return fileLookup(fs, path, file, args, at, externalNpx);
        const program = stat === 'ENOENT' ? programDirName(path) : undefined;
        return (program && programAt(program)) || { kind: 'error', code: stat };
      }
      if (file === '') return { kind: 'error', code: 'ENOENT' };
      let denied = false;
      // execvp, in PATH order: a file, or this machine's program in a program dir.
      for (const dir of pathDirectories(at.env.PATH ?? DEFAULT_PATH, at.cwd)) {
        const path = joinPath(dir, file);
        if (SH_PATHS.has(path)) return shellLookup(file, fs, args, at, options);
        const stat = statLookup(fs, path);
        if (stat === 'file') {
          const found = fileLookup(fs, path, path, args, at, externalNpx);
          // An `execve` ENOENT (an interpreter this machine lacks) goes on searching.
          if (found.kind !== 'error') return found;
          continue;
        }
        // A non-executable hit is remembered, the search goes on; it shadows the dir's program.
        if (stat === 'EACCES') {
          denied = true;
          continue;
        }
        const program = isProgramDir(dir, file) ? programAt(file) : null;
        if (program !== null) return program;
      }
      return { kind: 'error', code: denied ? 'EACCES' : 'ENOENT' };
    },
  };
}
