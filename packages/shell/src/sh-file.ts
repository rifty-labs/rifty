/**
 * A file this machine's sh reads (ADR-0618): whole-file preflight before its first effect, `sh
 * file`'s open, and the typed shell's run of a file by its `#!` line. Exec lookup itself
 * (executable-file.ts) needs none of it: what it starts as sh, sh checks here.
 */

import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import { type Admitted, envMissMessage, startFile } from './executable-file.ts';
import { physicalCwd, reach } from './program-dirs.ts';
import { parseLine } from './script-syntax.ts';
import type { CommandContext, ShellCommand, ShellCommandResult } from './types.ts';
import { ScriptSyntaxError } from './word-syntax.ts';

/** Node's `argv[1]` for its script as written: `path.resolve` of it from getcwd, as Node. */
function nodeEntry(fs: FsSync, cwd: string, spelled: string): string {
  return normalizePath(spelled.startsWith('/') ? spelled : joinPath(physicalCwd(fs, cwd), spelled));
}

function textOf(path: string, bytes: Uint8Array): string {
  let source: string;
  try {
    source = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(bytes);
  } catch {
    throw new NotImplementedError('shell.script.encoding', path);
  }
  if (source.includes('\0')) throw new NotImplementedError('shell.script.encoding', path);
  return source;
}

/** A file sh will read: UTF-8 without NUL, nothing in it rifty lacks. What is no syntax sh itself tells. */
export function checkShFile(path: string, bytes: Uint8Array): void {
  const text = textOf(path, bytes);
  try {
    parseLine(text, { dialect: 'sh', background: false, file: path });
  } catch (error) {
    if (!(error instanceof ScriptSyntaxError)) throw error;
  }
}

type Failed = { readonly code: number; readonly message: string };

/**
 * `sh file`: dash opens the file itself (no search, `#!` a comment). Nothing once it
 * passes preflight; else dash's status and message: absent is 2, a directory reads as empty.
 */
export function openShFile(
  fs: FsSync,
  name: string,
  file: string,
  cwd: string,
): Failed | undefined {
  const opened = open(fs, name, file, cwd);
  if (!('bytes' in opened)) return opened;
  checkShFile(opened.path, opened.bytes);
}

/** The text of the file sh runs, or its end without one. */
export function readShFile(fs: FsSync, file: string, cwd: string): string | Failed {
  const opened = open(fs, file, file, cwd);
  return 'bytes' in opened ? textOf(opened.path, opened.bytes) : opened;
}

function open(
  fs: FsSync,
  name: string,
  file: string,
  cwd: string,
): Failed | { readonly path: string; readonly bytes: Uint8Array } {
  const reached = reach(fs, cwd, file);
  if (reached.kind === 'missing') {
    const why = reached.code === 'ELOOP' ? 'Too many levels of symbolic links' : 'No such file';
    return { code: 2, message: `${name}: 0: cannot open ${file}: ${why}\n` };
  }
  if (reached.kind !== 'file') return { code: 0, message: '' };
  return { path: reached.path, bytes: fs.readFileBytesSync(reached.path) };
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
  execBin: FileExecutor,
  execSh: FileExecutor,
  own: { readonly node: ShellCommand | undefined; readonly sh: ShellCommand },
  cmd: string,
  file: Admitted,
  args: string[],
  ctx: CommandContext,
  externalNpx: boolean,
): Promise<ShellCommandResult> {
  const { path } = file;
  const started = startFile(fs, file, args, ctx, externalNpx);
  switch (started.kind) {
    case 'node':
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
