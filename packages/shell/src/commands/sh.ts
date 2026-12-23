/**
 * The shell's `sh` (ADR-0618), as Linux `/bin/sh` (dash): options parsed once
 * (`parseShInvocation`); a file starts this machine's sh process (`execSh`),
 * `-c <line>` runs the line in a fresh shell with this command's cwd, env and stdio.
 */
import type { FsSync } from '@riftydev/vfs';
import { openShFile } from '../sh-file.ts';
import { type ShLine, parseShInvocation } from '../sh-invocation.ts';
import type { CommandContext, ShellCommand, ShellCommandResult } from '../types.ts';

type Run = (path: string, args: string[], ctx: CommandContext) => Promise<ShellCommandResult>;

export function shCmd(
  execSh: Run,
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
    if (failed === undefined) return execSh(file, [...rest], ctx);
    ctx.stderr.write(failed.message);
    return failed.code;
  };
}
