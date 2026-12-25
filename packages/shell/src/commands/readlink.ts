/**
 * `readlink [-femnqsvz] FILE…` as GNU's: the text of a link, or with `-f`/`-e`/`-m` the path every
 * link followed (`-f`: its last name may be missing, `-e`: none, `-m`: any).
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { VfsError, isAbsolute } from '@riftydev/vfs/internal';
import type { CommandResolution } from '../command-resolver.ts';
import { reach } from '../program-dirs.ts';
import type { CommandContext, ShellCommand } from '../types.ts';
import { bareName, commandFileSystem, isWalkErrno, strerror } from './_shared.ts';
import { canonicalMissing } from './realpath.ts';

const LONG: Readonly<Record<string, string>> = {
  ...{ '--canonicalize': 'f', '--canonicalize-existing': 'e', '--canonicalize-missing': 'm' },
  ...{ '--no-newline': 'n', '--quiet': 'q', '--silent': 's', '--verbose': 'v', '--zero': 'z' },
};

export const readlink =
  (resolveCommand: (name: string, ctx: CommandContext) => CommandResolution): ShellCommand =>
  async (args, ctx) => {
    const names: string[] = [];
    let mode = '';
    let [bare, verbose, ended] = [false, false, false];
    let end = '\n';
    const usage = (message: string): number => {
      ctx.stderr.write(`readlink: ${message}\nTry 'readlink --help' for more information.\n`);
      return 1;
    };
    for (const arg of args) {
      if (ended || arg === '-' || !arg.startsWith('-')) names.push(arg);
      else if (arg === '--') ended = true;
      else if (arg.startsWith('--') && !Object.hasOwn(LONG, arg))
        throw new NotImplementedError(`shell.readlink.${arg}`, `option ${arg}`);
      else
        for (const letter of LONG[arg] ?? arg.slice(1)) {
          if ('fem'.includes(letter)) mode = letter;
          else if (letter === 'n') bare = true;
          else if (letter === 'z') end = '\0';
          else if ('qsv'.includes(letter)) verbose = letter === 'v';
          else return usage(`invalid option -- '${letter}'`);
        }
    }
    if (names.length === 0) return usage('missing operand');
    if (bare && names.length > 1) {
      ctx.stderr.write('readlink: ignoring --no-newline with multiple arguments\n');
      bare = false;
    }
    const fs = commandFileSystem(ctx);
    // One of this machine has a path and no file.
    const isProgram = (path: string) => resolveCommand(path, ctx).kind === 'registered';
    const read = (name: string): string => {
      if (name === '') throw new VfsError('ENOENT', name);
      // Not normalized: `link/..` is the link target's parent.
      const at = isAbsolute(name) ? name : `${ctx.cwd}/${name}`;
      if (mode === 'm') return canonicalMissing(fs, at);
      const path = at.replace(/(?<=[^/])\/+$/u, '');
      // `name/` is a directory's, what a link leads to.
      if (path !== at) {
        const stat = fs.statSyncOrNull(path);
        if (stat ? !stat.isDirectory : isProgram(path)) throw new VfsError('ENOTDIR', name);
        if (mode === '') throw new VfsError(stat ? 'EINVAL' : 'ENOENT', name);
      }
      if (mode === '') return fs.readlinkSync(path);
      const reached = reach(fs, '/', path);
      const there = mode === 'f' || reached.kind !== 'missing' || isProgram(path);
      if (reached.path !== undefined && there) return reached.path;
      throw new VfsError(reached.kind === 'missing' ? reached.code : 'ENOENT', name);
    };
    let status = 0;
    for (const name of names) {
      try {
        ctx.stdout.write(`${read(name)}${bare ? '' : end}`);
      } catch (error) {
        const known = isWalkErrno(error) || (error instanceof VfsError && error.code === 'EINVAL');
        if (!known) throw error;
        if (verbose) ctx.stderr.write(`readlink: ${bareName(name)}: ${strerror(error)}\n`);
        status = 1;
      }
    }
    return status;
  };
