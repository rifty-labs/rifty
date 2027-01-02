/**
 * `cd [-L|-P] [DIR|-]` — change the shell's cwd. No arg ⇒ `$HOME`, exported or not; unset, bash refuses and dash stays.
 *
 * Factory closure: takes the (sub)shell `ctx` belongs to, without a reverse import. dash ignores operands after the first;
 * `bash` refuses them. Errors (missing / not-a-dir) exit 1.
 *
 * The PWD is logical, as bash's `cd` without `-P`: `..` drops the previous name lexically (`cd
 * link/..` stays put), but only after the path up to it stats as a directory (bash's
 * `sh_canonpath` check: `cd dangling/..` fails with the walk's errno). `-P`: where the walk ends.
 */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { VfsError } from '@riftydev/vfs/internal';
import { reach } from '../program-dirs.ts';
import type { CommandContext, ShellCommand } from '../types.ts';
import { commandFileSystem, isWalkErrno, strerror } from './_shared.ts';

export interface Cwd {
  move(path: string, ctx: CommandContext): void;
  home(ctx: CommandContext): string | undefined;
  /** `$OLDPWD`. */
  previous(ctx: CommandContext): string | undefined;
}

const USAGE = { cd: 'cd [-L|[-P [-e]]] [-@] [dir]', pwd: 'pwd [-LP]' };
/** `cd`'s and `pwd`'s: `-P` or `-L`, the last one holds; `undefined`: a wrong one, told of. */
export function physicalOption(
  name: 'cd' | 'pwd',
  argv: readonly string[],
  ctx: CommandContext,
  bash: boolean,
): { readonly physical: boolean; readonly rest: readonly string[] } | undefined {
  let physical = false;
  let at = 0;
  for (; at < argv.length && /^-./su.test(argv[at]!); at++) {
    if (argv[at] === '--') return { physical, rest: argv.slice(at + 1) };
    const letters = argv[at]!.slice(1);
    const wrong = /[^LP]/u.exec(letters)?.[0];
    if (wrong === undefined) physical = letters.endsWith('P');
    else if (bash && name === 'cd' && 'e@'.includes(wrong))
      throw new NotImplementedError(`shell.cd.-${wrong}`);
    else {
      const usage = `invalid option\n${name}: usage: ${USAGE[name]}`;
      ctx.stderr.write(`${name}: ${bash ? `-${wrong}: ${usage}` : `Illegal option -${wrong}`}\n`);
      return undefined;
    }
  }
  return { physical, rest: argv.slice(at) };
}

export const cd =
  (shell: Cwd, bash: boolean): ShellCommand =>
  async (argv, ctx) => {
    const options = physicalOption('cd', argv, ctx, bash);
    if (options === undefined) return 2;
    const { physical, rest: args } = options;
    if (bash && args.length > 1) {
      ctx.stderr.write(`${ctx.diagnosticPrefix ?? ''}cd: too many arguments\n`);
      return 2;
    }
    // bash 5.3: an empty operand is refused, nothing moves (dash: stays put, 0). An empty `$HOME` is not.
    if (bash && args[0] === '') {
      ctx.stderr.write(`${ctx.diagnosticPrefix ?? ''}cd: null directory\n`);
      return 1;
    }
    const back = args[0] === '-';
    const previous = back ? shell.previous(ctx) : undefined;
    const target = back ? (previous ?? (bash ? undefined : ctx.cwd)) : (args[0] ?? shell.home(ctx));
    if (target === undefined) {
      if (bash)
        ctx.stderr.write(`${ctx.diagnosticPrefix ?? ''}cd: ${back ? 'OLDPWD' : 'HOME'} not set\n`);
      return bash ? 1 : 0;
    }
    const fs = commandFileSystem(ctx);
    const failed = (error: VfsError): number => {
      ctx.stderr.write(
        `${ctx.diagnosticPrefix ?? ''}cd: ${bash ? `${target}: ${strerror(error)}` : `can't cd to ${target}`}\n`,
      );
      return bash ? 1 : 2;
    };
    const moved = (path: string): number => {
      shell.move(path, ctx);
      // bash: `$OLDPWD` as it is.
      if (back) ctx.stdout.write(`${bash ? target : path}\n`);
      return 0;
    };
    if (physical) {
      const at = reach(fs, ctx.cwd, target);
      if (at.kind === 'dir') return moved(at.path);
      return failed(new VfsError(at.kind === 'missing' ? at.code : 'ENOTDIR', target));
    }
    const names: string[] = [];
    const here = (): string => `/${names.join('/')}`;
    /** The status of `here()` being no directory. */
    const refused = (): number | undefined => {
      try {
        if (fs.statSync(here()).isDirectory) return undefined;
        return failed(new VfsError('ENOTDIR', here()));
      } catch (error) {
        if (!isWalkErrno(error)) throw error;
        return failed(error);
      }
    };
    const start = target.startsWith('/') ? '' : ctx.cwd;
    for (const name of `${start}/${target}`.split('/')) {
      if (name === '' || name === '.') continue;
      if (name !== '..') names.push(name);
      else if (names.length > 0) {
        const status = refused();
        if (status !== undefined) return status;
        names.pop();
      }
    }
    return refused() ?? moved(here());
  };
