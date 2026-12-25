/**
 * This machine's programs for `child_process` (ADR-0595), with the shell: exec lookup
 * (exec-commands.ts) whose sh is this shell, a sh file run once it passes preflight, a command of
 * sh (`git`, `ls`) run as a program. A host installs the result into runtime-js
 * (`installChildCommandExecutor`). `Shell` itself loads on the first `sh` run: a guest that never
 * starts a shell never loads its commands.
 */

import { NotImplementedError, isSignalName } from '@riftydev/io';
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
import { type ShellProcesses, ownProcesses } from './processes.ts';
import { physicalCwd } from './program-dirs.ts';
import type { runScriptFile as RunScriptFile, ScriptEnd } from './script-execution.ts';
import { checkShFile, openShFile } from './sh-file.ts';
import { type ShLine, parseShInvocation } from './sh-invocation.ts';
import type { ShellOptions } from './shell.ts';
import type { CommandContext, ProcessExit, ShellCommand } from './types.ts';
import { ScriptSyntaxError } from './word-syntax.ts';

export { ShellCommandLifecycleError } from './lifecycle-error.ts';
export {
  freeRepositoryTurn,
  queuedRepositoryTurn,
  setRepositoryLockScope,
} from './repository-lock.ts';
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
  /** The processes of the machine this process is on. */
  readonly processes?: Pick<ShellProcesses, 'list' | 'signal'>;
  /** Where the realm's writes need admission (the Workbench owner's): as the terminal shell's. */
  readonly writes?: () => Pick<ShellOptions, 'mutationGuard' | 'assertPortablePaths'>;
}

/** A child's exit as the shell sees it. */
function shellExit(exit: ChildCommandExit): ProcessExit {
  if (exit.signal !== null && !isSignalName(exit.signal))
    throw new Error(`unknown child signal ${exit.signal}`);
  return exit as ProcessExit;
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
    stderrIsTTY: ctx.stderrIsTTY === true,
    ...(ctx.terminalInput ? { terminalInput: ctx.terminalInput } : {}),
  };
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * A line run in a fresh Shell with this process's cwd, env and stdio: `sh -c <line>`, whose `$0` is
 * `argv0` where the invocation names none, or (no `argv0`) one command of the machine.
 */
function shellProgram(
  line: string | undefined,
  argv0: string | undefined,
  sh: ShLine | undefined,
  options: ShellChildCommandOptions,
) {
  const { fileSystem, externalNpx, assertCommand, processes, writes } = options;
  return async (io: ChildCommandIo): Promise<ChildCommandExit> => {
    const fs = fileSystem?.() ?? syncMirror();
    if (line === undefined) {
      io.stderr.write('sh: 0: -c requires an argument\n');
      return { code: 2, signal: null };
    }
    const { Shell } = await import('./shell.ts');
    const nodePrograms = options.nodePrograms?.() ?? {};
    const runNode = async (args: readonly string[], ctx: CommandContext): Promise<ProcessExit> => {
      const cwd = physicalCwd(fs, ctx.cwd); // getcwd's
      const found = { kind: 'node', argv: args, cwd } as const;
      return shellExit(await io.spawn('node', args, found, stdioOf({ ...ctx, cwd })));
    };
    const nodeCommand =
      (entry: string): ShellCommand =>
      (argv, ctx) =>
        runNode([entry, ...argv], ctx);
    const npxEntry = nodeProgram(nodePrograms, 'npx');
    const admission = writes?.();
    const shell = new Shell({
      cwd: physicalCwd(fs, io.cwd), // getcwd's: through a link, git's repository is the target's
      env: { ...io.env },
      // Always named: git has no filesystem in a child's realm otherwise.
      fileSystem: fs,
      mutationGuard: admission?.mutationGuard,
      assertPortablePaths: admission?.assertPortablePaths,
      // A background job would outlive this sh; the kernel ends sh's tree with it.
      allowBackground: false,
      ...(processes ? { processes: { ...ownProcesses(), ...processes } } : {}),
      // A program is not looked up again, nor read as sh reads its builtins (dash's `echo`).
      ...(argv0 === undefined ? { program: true } : { binSh: true, shName: sh?.zero ?? argv0, sh }),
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
        ...(io.pid === undefined ? {} : { process: io.pid }),
        ...(io.signal === undefined ? {} : { signal: io.signal }),
        ...(io.stdin === undefined ? {} : { stdin: io.stdin }),
        ...(io.terminal ? { isTTY: true, terminal: io.terminal, ...io.terminal.current() } : {}),
        stderrIsTTY: io.stderrIsTTY === true,
        ...(io.terminalInput ? { terminalInput: io.terminalInput } : {}),
        onOutput: (bytes, stream) => (stream === 'stdout' ? io.stdout : io.stderr).write(bytes),
        awaitAbortSettlement: true,
      });
      return result.exit;
    } catch (error) {
      // As the terminal reports a line it cannot run: loud, status 1.
      io.stderr.write(`${argv0 === undefined ? '' : 'sh: '}${message(error)}\n`);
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
      return { kind: 'program', run: shellProgram(invocation.line, name, invocation, options) };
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

/** A word the line takes as it is: no expansion, no operator. */
const literal = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/** `ls`, `git`, `env` … in a program directory: the shell's own command, started as a program. */
function commandProgram(
  name: string,
  args: readonly string[],
  options: ShellChildCommandOptions,
): ChildCommandLookup {
  const line = [name, ...args.map(literal)].join(' ');
  return { kind: 'program', run: shellProgram(line, undefined, undefined, options) };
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
      command: (name, args) => commandProgram(name, args, options),
    },
    options,
  );
}
