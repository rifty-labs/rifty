import { NotImplementedError } from '@riftydev/io';
import type { CommandResolution } from '../command-resolver.ts';
import type { BinExecutor, ShellOptions } from '../shell.ts';
import type { CommandContext, ShellCommand } from '../types.ts';

/** Local npm exec subset; resolution and execution keep their existing owners. */
export function npx(
  resolveBin: (name: string, cwd: string) => CommandResolution,
  execute: BinExecutor | undefined,
  assertCommand: ShellOptions['assertCommand'],
  packages?: ShellCommand,
): ShellCommand {
  /** What is not a bin of this project: npm's own npx where the host has it. */
  const other = (feature: string, args: string[], ctx: CommandContext) => {
    if (packages === undefined) throw new NotImplementedError(feature);
    return packages(args, ctx);
  };
  return async (args, ctx) => {
    let index = 0;
    while (args[index] === '--no-install') index++;
    if (args[index] === '--') index++;
    else if (args[index]?.startsWith('-')) return other('shell.npx.options', args, ctx);
    const name = args[index++];
    if (!name) return other('shell.npx.interactive', args, ctx);
    if (name.includes('@') || name.includes('/') || name.includes('\\') || name.includes(':')) {
      return other('shell.npx.package-spec', args, ctx);
    }
    const argv = args.slice(index);
    assertCommand?.(name, argv);
    const selected = resolveBin(name, ctx.cwd);
    if (selected.kind !== 'file') return other('shell.npx.acquire', args, ctx);
    if (!execute) {
      ctx.stderr.write(`${name}: cannot execute ${selected.path}: no Node executor configured\n`);
      return 126;
    }
    return execute(selected.path, argv, ctx);
  };
}
