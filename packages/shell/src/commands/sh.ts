/**
 * The shell's `sh` (ADR-0618), as Linux `/bin/sh` (dash): options parsed once
 * (`parseShInvocation`); a file starts this machine's sh process (`execSh`, where the host has one),
 * `-c <line>` runs the line in a fresh shell with this command's cwd, env and stdio.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { openShFile } from '../sh-file.ts';
import { type ShLine, parseShInvocation } from '../sh-invocation.ts';
import type { CommandContext, ShellCommand, ShellCommandResult } from '../types.ts';

type Run = (path: string, args: string[], ctx: CommandContext) => Promise<ShellCommandResult>;

export function shCmd(
  execSh: Run | undefined,
  fileSystem: () => FsSync,
  runLine: (line: string, sh: ShLine, ctx: CommandContext) => Promise<ShellCommandResult>,
): ShellCommand {
  return async (args, ctx) => {
    const invocation = parseShInvocation(args);
    if (invocation.kind === 'line') {
      if (invocation.line !== undefined) return runLine(invocation.line, invocation, ctx);
      ctx.stderr.write('sh: 0: -c requires an argument\n');
      return 2;
    }
    const { file, args: rest } = invocation;
    // dash names its diagnostics by its argv[0].
    const name = ctx.argv0 ?? 'sh';
    const failed = openShFile(ctx.fileSystem ?? fileSystem(), name, file, ctx.cwd);
    if (failed !== undefined) {
      ctx.stderr.write(failed.message);
      return failed.code;
    }
    if (execSh === undefined)
      throw new NotImplementedError('shell.script.host', `${file}: this host runs no sh process`);
    return execSh(file, [...rest], ctx);
  };
}
