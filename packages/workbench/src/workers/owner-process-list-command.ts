import { NotImplementedError } from '@riftydev/io';
import { type ProcessSnapshot, formatProcessSnapshot } from '@riftydev/kernel';
import type { ShellCommand } from '@riftydev/shell';

export function createOwnerProcessListCommand(
  snapshot: () => readonly ProcessSnapshot[],
): ShellCommand {
  return async (args, ctx) => {
    const listing = await formatProcessSnapshot(args, snapshot);
    if (listing === null) {
      throw new NotImplementedError('workbench.ps', `unsupported ps form: ps ${args.join(' ')}`);
    }
    ctx.stdout.write(listing.stdout);
    return listing.code;
  };
}
