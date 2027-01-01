/**
 * What the shell itself runs from a file: a sh file checked whole before sh starts (ADR-0618), a
 * typed file by its `#!` line. The parser comes with it, so only the Shell's own graph imports
 * this: exec lookup opens a sh file (sh-open.ts), its sh reads it.
 */

import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import { type Admitted, envMissMessage, executable, startFile } from './executable-file.ts';
import { physicalCwd, reach } from './program-dirs.ts';
import { parseLine } from './script-syntax.ts';
import { shText } from './sh-open.ts';
import type { CommandContext, ShellCommand, ShellCommandResult } from './types.ts';
import { ScriptSyntaxError } from './word-syntax.ts';

/** Node's `argv[1]` for its script as written: `path.resolve` of it from getcwd, as Node. */
function nodeEntry(fs: FsSync, cwd: string, spelled: string): string {
  return normalizePath(spelled.startsWith('/') ? spelled : joinPath(physicalCwd(fs, cwd), spelled));
}

/** Nothing in the file rifty lacks, or its named refusal. What is no syntax sh itself tells. */
export function checkShFile(path: string, bytes: Uint8Array): void {
  const text = shText(path, bytes);
  try {
    parseLine(text, { dialect: 'sh', background: false, file: path });
  } catch (error) {
    if (!(error instanceof ScriptSyntaxError)) throw error;
  }
}

const EXECVE = {
  ENOENT: 'No such file or directory',
  ENOTDIR: 'Not a directory',
  ELOOP: 'Too many levels of symbolic links',
};

/** Why `execve` does not start `interpreter`, no program of this machine (a script there: its own). */
function interpreterError(fs: FsSync, cwd: string, interpreter: string): string {
  const there = reach(fs, cwd, interpreter);
  if (there.kind === 'missing') return EXECVE[there.code];
  const script = there.kind === 'file' && executable(there.stat ?? {});
  return script ? EXECVE.ENOENT : 'Permission denied';
}

export type FileExecutor = (
  path: string,
  args: string[],
  ctx: CommandContext,
  /** The file as it was named: its process's command line holds that. */
  spelled?: string,
) => Promise<ShellCommandResult>;

/**
 * Run a resolved file as the kernel would: by its `#!` line; node via
 * `execBin`, or with node options (`env -S node --flag`) via the shell's `node`;
 * a sh file via `execSh`; argv as `startFile` built it.
 */
export async function runFile(
  fs: FsSync,
  execBin: FileExecutor | undefined,
  execSh: FileExecutor,
  own: {
    readonly node: ShellCommand | undefined;
    readonly sh: ShellCommand;
    readonly bash: ShellCommand;
  },
  cmd: string,
  file: Admitted,
  args: string[],
  ctx: CommandContext,
  externalNpx: boolean,
  /** `bash`: a bash (the terminal too) starts it; `exec`: by its `exec`. */
  diagnostic?: { where: string; bash: boolean; exec: boolean },
): Promise<ShellCommandResult> {
  const { path } = file;
  const noExecutor = () => {
    ctx.stderr.write(`${cmd}: cannot execute ${path}: no Node executor configured\n`);
    return 126;
  };
  let started: ReturnType<typeof startFile>;
  try {
    started = startFile(fs, file, args, ctx, externalNpx);
  } catch (error) {
    if (!execBin && error instanceof NotImplementedError) return noExecutor();
    throw error;
  }
  if (!execBin && (started.kind === 'sh' || started.kind === 'sh-words')) return noExecutor();
  switch (started.kind) {
    case 'denied':
      ctx.stderr.write(`${diagnostic?.where ?? ''}${file.spelled}: Permission denied\n`);
      return 126;
    case 'bash':
      return own.bash([...started.argv], { ...ctx, argv0: cmd, executable: started.path });
    case 'node':
      if (!execBin) return noExecutor();
      if (started.options.length === 0) {
        const [spelled, ...rest] = started.argv;
        return execBin(nodeEntry(fs, ctx.cwd, spelled!), rest, ctx, spelled);
      }
      if (own.node === undefined) {
        throw new NotImplementedError(
          'shell.exec.node-option',
          `${path}: node options on its '#!' line need a node command in this shell`,
        );
      }
      // node parses its options and finds its script from its cwd, the physical one (getcwd).
      return own.node([...started.options, ...started.argv], {
        ...ctx,
        cwd: physicalCwd(fs, ctx.cwd),
      });
    case 'sh-words':
      return own.sh([...started.argv], { ...ctx, argv0: started.name });
    case 'sh': {
      checkShFile(started.path, started.bytes);
      const [zero, ...rest] = started.argv;
      return execSh(zero!, rest, ctx);
    }
    case 'env-miss':
      ctx.stderr.write(envMissMessage(started.program, started.denied));
      return started.denied ? 126 : 127;
    case 'no-interpreter':
      if (diagnostic?.bash) {
        // What bash reads, without the line (the terminal leaves out bash's `bash: `); the file as
        // named, by `exec` after the cwd, `..` and all.
        const reader = diagnostic.where.replace(/line \d+: $/u, '');
        // Found on PATH: no second `/` after the entry's own, an empty entry is `.`.
        const entry = cmd.includes('/') ? undefined : file.spelled.slice(0, -cmd.length);
        const spelled =
          entry === undefined ? file.spelled : (entry.replace(/\/\/$/u, '/') || './') + cmd;
        const full = diagnostic.exec && !spelled.startsWith('/');
        const cwd = ctx.cwd === '/' ? '' : ctx.cwd;
        const named = full ? `${cwd}/${spelled.replace(/^\.\//u, '')}` : spelled;
        const shown = started.interpreter.replace(/\r$/u, '^M');
        const why = interpreterError(fs, ctx.cwd, started.interpreter);
        ctx.stderr.write(`${reader}${named}: ${shown}: bad interpreter: ${why}\n`);
        return 126;
      }
      if (started.interpreter.endsWith('\r')) {
        ctx.stderr.write(
          `${cmd}: ${started.interpreter.slice(0, -1)}^M: bad interpreter: No such file or directory\n`,
        );
        return 126;
      }
      // `/bin/sh` (dash) reports the failed execve as a miss: 127.
      ctx.stderr.write(
        `${cmd}: ${started.interpreter}: bad interpreter: No such file or directory\n`,
      );
      return 127;
    case 'shell-command':
      throw new NotImplementedError(
        'shell.exec.env-command',
        `${path}: '#!/usr/bin/env ${started.program}' names a command of rifty's sh, not a program file`,
      );
  }
}
