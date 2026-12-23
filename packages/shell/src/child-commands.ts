/**
 * This machine's programs for `child_process` (ADR-0595), with the shell: exec lookup
 * (exec-commands.ts) whose sh is this shell, a sh file run once it passes preflight, a command of
 * sh a named refusal pointing to `sh -c`. A host installs the result into runtime-js
 * (`installChildCommandExecutor`). `Shell` itself loads on the first `sh` run: a guest that never
 * starts a shell never loads its commands.
 */

import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { syncMirror } from '@riftydev/vfs/internal';
import {
  type ChildCommandExecutor,
  type ChildCommandExit,
  type ChildCommandIo,
  type ChildCommandLookup,
  type ChildCommandStdio,
  type ExecCommandOptions,
  type LookupAt,
  execCommands,
  nodeProgram,
} from './exec-commands.ts';
import { physicalCwd } from './program-dirs.ts';
import type { runScriptFile as RunScriptFile, ScriptEnd } from './script-execution.ts';
import { ScriptSyntaxError } from './script-syntax.ts';
import { checkShFile, openShFile } from './sh-file.ts';
import { parseShInvocation } from './sh-invocation.ts';
import type { CommandContext, ProcessExit, ShellCommand } from './types.ts';

export { ShellCommandLifecycleError } from './lifecycle-error.ts';
export type { CommandContext } from './types.ts';
export type {
  ChildCommandExecutor,
  ChildCommandExit,
  ChildCommandFound,
  ChildCommandIo,
  ChildCommandLookup,
  ChildCommandOutput,
  ChildCommandProgram,
  ChildCommandStdio,
} from './exec-commands.ts';

export interface ShellChildCommandOptions extends ExecCommandOptions {
  readonly assertCommand?: (name: string) => void;
}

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
    const nodePrograms = options.nodePrograms?.() ?? {};
    const runNode = async (args: readonly string[], ctx: CommandContext): Promise<ProcessExit> => {
      const cwd = physicalCwd(fileSystem?.() ?? syncMirror(), ctx.cwd); // getcwd's
      const found = { kind: 'node', argv: args, cwd } as const;
      return shellExit(await io.spawn('node', args, found, stdioOf({ ...ctx, cwd })));
    };
    const nodeCommand =
      (entry: string): ShellCommand =>
      (argv, ctx) =>
        runNode([entry, ...argv], ctx);
    const npxEntry = nodeProgram(nodePrograms, 'npx');
    const shell = new Shell({
      cwd: io.cwd,
      env: { ...io.env },
      ...(fileSystem === undefined ? {} : { fileSystem: fileSystem() }),
      // A background job would outlive this sh; the kernel ends sh's tree with it.
      allowBackground: false,
      binSh: true,
      shName: argv0,
      externalNpx: externalNpx?.(),
      ...(npxEntry === undefined ? {} : { npxPackages: nodeCommand(npxEntry) }),
      assertCommand,
      execBin: (path, argv, ctx) => runNode([path, ...argv], ctx),
      execSh: async (path, argv, ctx) => {
        const args = [path, ...argv];
        return shellExit(await io.spawn('sh', args, { kind: 'sh', argv: args }, stdioOf(ctx)));
      },
    });
    for (const [name, entry] of Object.entries(nodePrograms))
      if (name !== 'npx') shell.registerCommand(name, nodeCommand(entry));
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
  at: LookupAt,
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
  return execCommands(
    {
      sh: (name, fs, args, at) => shellLookup(name, fs, args, at, options),
      shFile: (path, bytes, argv) =>
        checked(() => {
          checkShFile(path, bytes);
          return { kind: 'sh', argv };
        }),
      command: shellCommandRefusal,
    },
    options,
  );
}
