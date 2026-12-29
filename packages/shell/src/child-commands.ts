/**
 * This machine's programs for `child_process` (ADR-0595), with the shell: exec lookup
 * (exec-commands.ts) whose sh is this shell, a command of sh (`git`, `ls`) run as a program. A host
 * installs the result into runtime-js (`installChildCommandExecutor`). `Shell` itself, the parser
 * with it, loads on the first `sh` run: a guest that never starts a shell never loads it.
 */

import { NotImplementedError, SIGNALS } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { syncMirror } from '@riftydev/vfs/internal';
import { DASH_SH_BUILTINS, PACKAGE_MANAGERS } from './command-names.ts';
import {
  type ChildCommandExecutor,
  type ChildCommandExit,
  type ChildCommandFound,
  type ChildCommandIo,
  type ChildCommandLookup,
  type ChildCommandProgram,
  type ExecCommandOptions,
  type LookupAt,
  Replaced,
  execCommands,
  nodeProgram,
} from './exec-commands.ts';
import { SH_PATH } from './executable-file.ts';
import type { ShellProcesses } from './processes.ts';
import { physicalCwd } from './program-dirs.ts';
import { type ShInvocation, type ShLine, fileArgv, parseShInvocation } from './sh-invocation.ts';
import { openShFile, readShFile } from './sh-open.ts';
import type { ShellOptions } from './shell.ts';
import type { CommandContext, ProcessExit, ShellCommand } from './types.ts';

export { ShellCommandLifecycleError } from './lifecycle-error.ts';
export {
  freeOwnerTurn as freeRepositoryTurn,
  queuedOwnerTurn as queuedRepositoryTurn,
} from './index-lock.ts';
export { setRepositoryLockScope } from './repository-lock.ts';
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

export interface ShellChildCommandOptions
  extends ExecCommandOptions,
    Pick<ShellOptions, 'npxContext' | 'uid'> {
  readonly assertCommand?: (name: string) => void;
  /** The processes of the machine this process is on. */
  readonly processes?: Pick<ShellProcesses, 'list' | 'signal'>;
  /** Where the realm's writes need admission (the Workbench owner's): as the terminal shell's. */
  readonly writes?: () => Pick<ShellOptions, 'mutationGuard' | 'assertPortablePaths'>;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** What a fresh Shell runs with this process's cwd, env and stdio: a program sh reads, by `-c` or from a file. */
interface ShProgram extends Partial<ShLine> {
  readonly text: string;
  /** The file the text is of. */
  readonly file?: string;
  /** Not sh: one command of the machine. */
  readonly command?: true;
  /** The process is this sh's own: `exec` gives it to a sh file, or to a node this allows (`Replaced`). */
  readonly becomes?: (argv: readonly string[]) => boolean;
}

/** As the terminal reports a line it cannot run: loud, status 1. */
function refusedRun(io: ChildCommandIo, error: unknown, prefix = 'sh: '): ProcessExit {
  io.stderr.write(`${prefix}${message(error)}\n`);
  return { code: 1, signal: null };
}

async function runSh(
  {
    text,
    file,
    command,
    becomes,
    bash,
    zero = 'sh',
    params = [],
    options: flags = new Set(),
  }: ShProgram,
  options: ShellChildCommandOptions,
  io: ChildCommandIo,
): Promise<ProcessExit> {
  const { fileSystem, externalNpx, assertCommand, processes, writes } = options;
  const fs = fileSystem?.() ?? syncMirror();
  const { Shell, ownProcesses, start } = await import('./child-shell.ts');
  const nodePrograms = options.nodePrograms?.() ?? {};
  const runNode = (args: readonly string[], ctx: CommandContext): Promise<ProcessExit> => {
    const cwd = physicalCwd(fs, ctx.cwd); // getcwd's
    return start(io, 'node', args, { kind: 'node', argv: args, cwd }, { ...ctx, cwd }, becomes);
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
    uid: options.uid,
    // Always named: git has no filesystem in a child's realm otherwise.
    fileSystem: fs,
    mutationGuard: admission?.mutationGuard,
    assertPortablePaths: admission?.assertPortablePaths,
    // A background job would outlive this sh; the kernel ends sh's tree with it.
    allowBackground: false,
    ...(processes ? { processes: { ...ownProcesses(), ...processes } } : {}),
    // A program is not looked up again, nor read as sh reads its builtins (dash's `echo`).
    ...(command
      ? { program: true }
      : {
          binSh: true,
          shName: zero,
          sh: { params, options: flags, bash, deaf: io.deaf === true },
          process: !!becomes,
        }),
    externalNpx: externalNpx?.(),
    npxContext: options.npxContext,
    ...(npxEntry === undefined ? {} : { npxPackages: nodeCommand(npxEntry) }),
    assertCommand,
    execBin: (path, argv, ctx) => runNode([path, ...argv], ctx),
    execSh: async (path, argv, ctx) => {
      const args = [path, ...argv];
      return start(io, 'sh', args, shFile(args, options), ctx, becomes);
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
      if (found.kind !== 'program') return start(io, name, argv, found, ctx, becomes);
      const around = shell.around;
      const run: ChildCommandProgram = (child) =>
        found.run({
          ...child,
          deaf: around.ignoresInt,
          listenInt: (listener) => {
            around.carry(listener !== undefined);
            child.listenInt?.(listener);
          },
        });
      return start(io, name, argv, { ...found, run }, ctx, becomes);
    });
  }
  try {
    const result = await shell.run(text, {
      ...(file === undefined ? {} : { file }),
      ...(io.listenInt && { listenInt: io.listenInt }),
      ...(io.pid === undefined ? {} : { process: io.pid }),
      ...(io.signal === undefined ? {} : { signal: io.signal }),
      ...(io.stdin === undefined ? {} : { stdin: io.stdin }),
      ...(io.terminal ? { isTTY: true, terminal: io.terminal, ...io.terminal.current() } : {}),
      stderrIsTTY: io.stderrIsTTY === true,
      outputs: io.outputs,
      ...(io.terminalInput ? { terminalInput: io.terminalInput } : {}),
      onOutput: (bytes, stream) => (stream === 'stdout' ? io.stdout : io.stderr).write(bytes),
      awaitAbortSettlement: true,
    });
    return result.exit;
  } catch (error) {
    if (error instanceof Replaced) throw error;
    return refusedRun(io, error, command ? '' : bash ? 'bash: ' : 'sh: ');
  } finally {
    await shell.dispose();
  }
}

/** `sh -c <line>`. */
function shellProgram(
  { line, ...sh }: Extract<ShInvocation, { kind: 'line' }>,
  argv0: string,
  options: ShellChildCommandOptions,
) {
  return async (io: ChildCommandIo): Promise<ChildCommandExit> => {
    if (line !== undefined)
      return runSh({ ...sh, text: line, zero: sh.zero ?? argv0 }, options, io);
    io.stderr.write(
      sh.bash ? `${argv0}: -c: option requires an argument\n` : 'sh: 0: -c requires an argument\n',
    );
    return { code: 2, signal: null };
  };
}

const shFile = (argv: readonly string[], options: ShellChildCommandOptions) =>
  ({
    kind: 'sh',
    argv,
    // Never `Replaced`: this sh has no process of its own to give away.
    run: (io) => runShFile(argv, options, io) as Promise<ChildCommandExit>,
  }) satisfies ChildCommandFound;

/** The one start of this machine's sh: its options parsed once, a line or a file. */
function shellLookup(
  name: string,
  fs: FsSync,
  args: readonly string[],
  at: LookupAt,
  options: ShellChildCommandOptions,
): ChildCommandLookup {
  try {
    const invocation = parseShInvocation(args);
    if (invocation.kind === 'line')
      return { kind: 'program', run: shellProgram(invocation, name, options) };
    const opened = openShFile(fs, name, invocation.file, at.cwd);
    if ('path' in opened) return shFile(fileArgv(invocation, args), options);
    return {
      kind: 'program',
      run: async (io) => {
        io.stderr.write(opened.message);
        return { code: opened.code, signal: null };
      },
    };
  } catch (error) {
    if (error instanceof NotImplementedError) return { kind: 'refusal', error };
    throw error;
  }
}

const ONE_COMMAND = /^[ \t]*[\w./@%+,:-]+(?:[ \t]+[\w./@%+,:=-]+)*\s*$/;
const RESERVED = new Set(
  'if then else elif fi for while until do done case esac in time'.split(' '),
);

/** What dash says of `line`, one plain command, when this machine has no such program. */
function lineMiss(
  args: readonly string[],
  name: string,
  isThere: (word: string, rest: readonly string[]) => boolean,
) {
  const sh = parseShInvocation(args);
  if (sh.kind !== 'line' || sh.options.size > 0 || !ONE_COMMAND.test(sh.line ?? '')) return;
  const [word = '', ...rest] = (sh.line ?? '').trim().split(/\s+/);
  if (DASH_SH_BUILTINS.has(word) || RESERVED.has(word) || PACKAGE_MANAGERS.has(word)) return;
  if (isThere(word, rest)) return;
  return { code: 127, stderr: `${sh.zero ?? name}: 1: ${word}: not found\n` };
}

/** A word the line takes as it is: no expansion, no operator. */
const literal = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/** `ls`, `git`, `env` … in a program directory: the shell's own command, started as a program. */
function commandProgram(
  name: string,
  args: readonly string[],
  options: ShellChildCommandOptions,
): ChildCommandLookup {
  // `env` becomes its program, `timeout` passes signals to it.
  const exec = name === 'env' || name === 'timeout' ? ['exec'] : [];
  const line = [...exec, name, ...args.map(literal)].join(' ');
  return { kind: 'program', run: (io) => runSh({ text: line, command: true }, options, io) };
}

/**
 * `sh <argv>` of a file as this process (ADR-0618): its exit, or the program `exec` gave the
 * process to.
 */
export async function runShFile(
  argv: readonly string[],
  options: ShellChildCommandOptions,
  io: ChildCommandIo,
  becomes?: (argv: readonly string[]) => boolean,
): Promise<ChildCommandExit | Replaced> {
  const invocation = parseShInvocation(argv);
  if (invocation.kind !== 'file') throw new Error(`runShFile: ${argv.join(' ')}`);
  const { file, args, options: flags } = invocation;
  const fs = options.fileSystem?.() ?? syncMirror();
  let read: ReturnType<typeof readShFile>;
  try {
    read = readShFile(fs, file, io.cwd);
  } catch (error) {
    if (error instanceof NotImplementedError) return refusedRun(io, error);
    throw error;
  }
  if (!('text' in read)) {
    io.stderr.write(read.message);
    return { code: read.code, signal: null };
  }
  const { text, path } = read;
  const program = {
    text,
    file: path,
    zero: file,
    params: args,
    options: flags,
    ...(becomes && { becomes }),
  };
  try {
    const end = await runSh(program, options, io);
    if (end.signal === null || io.signal?.aborted || !becomes) return end;
    // The sh, or the program `exec` put in its place, died of it: so does this process.
    if (io.pid !== undefined) options.processes?.signal(io.pid, end.signal);
    return { code: 128 + SIGNALS[end.signal], signal: null };
  } catch (error) {
    if (error instanceof Replaced) return error;
    throw error;
  }
}
export type { Replaced };

/** The executor a host installs into runtime-js. */
export function createShellChildCommands(
  options: ShellChildCommandOptions = {},
): ChildCommandExecutor {
  const commands: ChildCommandExecutor = execCommands(
    {
      sh(name, fs, args, at, path) {
        if (path)
          return {
            kind: 'program',
            async run(io) {
              const { bashInvocation } = await import('./child-shell.ts');
              try {
                const invocation = bashInvocation(args, path, name, at.env);
                return await shellProgram({ kind: 'line', ...invocation }, name, options)(io);
              } catch (error) {
                if (!(error instanceof NotImplementedError)) throw error;
                return refusedRun(io, error, 'bash: ');
              }
            },
          };
        const found = shellLookup(name, fs, args, at, options);
        if (found.kind !== 'program') return found;
        const { cwd, programs } = at;
        const env = { PATH: SH_PATH, ...at.env };
        const isThere = (word: string, rest: readonly string[]) => {
          const there = commands.lookup(word, rest, { cwd, env, programs });
          return there.kind !== 'error' || there.code !== 'ENOENT';
        };
        return { ...found, miss: () => lineMiss(args, name, isThere) };
      },
      shFile: (argv) => shFile(argv, options),
      command: (name, args) => commandProgram(name, args, options),
    },
    options,
  );
  return commands;
}
