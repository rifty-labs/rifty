/**
 * The shell's `sh` (ADR-0618), as Linux `/bin/sh` (dash): options parsed once
 * (`parseShInvocation`); a file starts this machine's sh process (`execSh`), if the host has one,
 * `-c <line>` runs the line in a fresh shell with this command's cwd, env and stdio.
 */
import type { FsSync } from '@riftydev/vfs';
import { bashInvocation } from '../bash-program.ts';
import { checkShFile } from '../sh-file.ts';
import { type ShLine, fileArgv, parseShInvocation } from '../sh-invocation.ts';
import { openShFile, readShFile } from '../sh-open.ts';
import type { CommandContext, ShellCommand, ShellCommandResult } from '../types.ts';
import { commandFileSystem } from './_shared.ts';

type Run = (path: string, args: string[], ctx: CommandContext) => Promise<ShellCommandResult>;
type RunLine = (line: string, sh: ShLine, ctx: CommandContext) => Promise<ShellCommandResult>;

/** `sh <argv>` of a file where the host starts no process for it: a fresh shell reads it here. */
export function shFileHere(fileSystem: () => FsSync, runLine: RunLine): Run {
  return async (first, rest, ctx) => {
    const invocation = parseShInvocation([first, ...rest]);
    if (invocation.kind !== 'file') throw new Error(`sh file: ${first}`);
    const { file, args, options } = invocation;
    const read = readShFile(ctx.fileSystem ?? fileSystem(), file, ctx.cwd);
    if ('text' in read) return runLine(read.text, { zero: file, params: args, options }, ctx);
    ctx.stderr.write(read.message);
    return read.code;
  };
}

export function bashCmd(runLine: RunLine): ShellCommand {
  return async (args, ctx) => {
    const name = ctx.argv0 ?? 'bash';
    const invocation = bashInvocation(args, ctx.executable!, name, commandFileSystem(ctx), ctx);
    if ('code' in invocation) {
      ctx.stderr.write(invocation.message);
      return invocation.code;
    }
    if (invocation.told) ctx.stderr.write(invocation.told);
    return runLine(invocation.text, invocation, ctx);
  };
}

export function shCmd(execSh: Run, fileSystem: () => FsSync, runLine: RunLine): ShellCommand {
  return async (args, ctx) => {
    const invocation = parseShInvocation(args);
    if (invocation.kind === 'line') {
      if (invocation.line !== undefined) return runLine(invocation.line, invocation, ctx);
      ctx.stderr.write('sh: 0: -c requires an argument\n');
      return 2;
    }
    const { file } = invocation;
    // dash names its diagnostics by its argv[0].
    const name = ctx.argv0 ?? 'sh';
    const fs = ctx.fileSystem ?? fileSystem();
    const opened = openShFile(fs, name, file, ctx.cwd);
    if ('path' in opened) {
      checkShFile(opened.path, fs.readFileBytesSync(opened.path));
      const [zero, ...rest] = fileArgv(invocation, args);
      return execSh(zero!, rest, ctx);
    }
    ctx.stderr.write(opened.message);
    return opened.code;
  };
}
