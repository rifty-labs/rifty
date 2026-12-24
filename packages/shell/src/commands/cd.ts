/**
 * `cd [DIR]` — change the shell's cwd. No arg ⇒ `$HOME`, exported or not; unset, bash refuses and dash stays.
 *
 * Factory closure: takes the shell's `setCwd` sink so the builtin can move
 * the (sub)shell `ctx` belongs to without a reverse import. dash ignores operands after the first;
 * `bash` refuses them. Errors (missing / not-a-dir) exit 1.
 *
 * The PWD is logical, as bash's `cd` without `-P`: `..` drops the previous name lexically (`cd
 * link/..` stays put), but only after the path up to it stats as a directory (bash's
 * `sh_canonpath` check: `cd dangling/..` fails with the walk's errno).
 */

import { VfsError } from '@riftydev/vfs/internal';
import type { CommandContext, ShellCommand } from '../types.ts';
import { commandFileSystem, isWalkErrno, strerror } from './_shared.ts';

export const cd =
  (
    setCwd: (path: string, ctx: CommandContext) => void,
    home: (ctx: CommandContext) => string | undefined,
    bash: boolean,
  ): ShellCommand =>
  async (argv, ctx) => {
    const args = argv[0] === '--' ? argv.slice(1) : argv;
    if (bash && args.length > 1 && (args !== argv || !args[0]!.startsWith('-'))) {
      ctx.stderr.write('cd: too many arguments\n');
      return 2;
    }
    const target = args[0] ?? home(ctx);
    if (target === undefined) {
      if (bash) ctx.stderr.write('cd: HOME not set\n');
      return bash ? 1 : 0;
    }
    const fs = commandFileSystem(ctx);
    const names: string[] = [];
    const here = (): string => `/${names.join('/')}`;
    const isDirectory = (): boolean => {
      try {
        if (fs.statSync(here()).isDirectory) return true;
        ctx.stderr.write(`cd: ${target}: ${strerror(new VfsError('ENOTDIR', here()))}\n`);
      } catch (error) {
        if (!isWalkErrno(error)) throw error;
        ctx.stderr.write(`cd: ${target}: ${strerror(error)}\n`);
      }
      return false;
    };
    const start = target.startsWith('/') ? '' : ctx.cwd;
    for (const name of `${start}/${target}`.split('/')) {
      if (name === '' || name === '.') continue;
      if (name !== '..') names.push(name);
      else if (names.length > 0) {
        if (!isDirectory()) return 1;
        names.pop();
      }
    }
    if (!isDirectory()) return 1;
    setCwd(here(), ctx);
    return 0;
  };
