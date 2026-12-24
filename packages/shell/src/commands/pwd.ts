/** `pwd [-L|-P]` — print the current working directory; `-P`: links followed. */

import { physicalCwd } from '../program-dirs.ts';
import type { ShellCommand } from '../types.ts';
import { commandFileSystem } from './_shared.ts';
import { physicalOption } from './cd.ts';

export const pwd =
  (bash: boolean): ShellCommand =>
  async (argv, ctx) => {
    const options = physicalOption('pwd', argv, ctx, bash);
    if (options === undefined) return 2;
    const path = options.physical ? physicalCwd(commandFileSystem(ctx), ctx.cwd) : ctx.cwd;
    ctx.stdout.write(`${path}\n`);
    return 0;
  };
