import type { makeGit } from '@riftydev/git';
import {
  type LinkResolvingFsSync,
  VfsError,
  joinPath,
  normalizePath,
} from '@riftydev/vfs/internal';
import { lstat, reach } from '../program-dirs.ts';
import type { CommandContext } from '../types.ts';
import {
  OutsideRepoPathspecError,
  type PathspecMapper,
  renderCheckoutOrFatal,
} from './_git-checkout.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';
import { commandFileSystem, present, strerror } from './_shared.ts';

type Git = ReturnType<typeof makeGit>;

const MV: VerbOptions = {
  verb: 'mv',
  usage:
    'usage: git mv [-v] [-f] [-n] [-k] <source> <destination>\n' +
    '   or: git mv [-v] [-f] [-n] [-k] <source>... <destination-directory>\n',
  names: { verbose: 'v', 'dry-run': 'n', force: 'f', k: 'k', sparse: '' },
};

interface MvPlan {
  readonly from: string;
  readonly to: string;
  readonly on: { verbose: boolean; 'dry-run': boolean; force: boolean };
}

export function parseMv(args: readonly string[]): MvPlan {
  const { options, operands } = parseOptions(MV, args.slice(1));
  const on = { verbose: false, 'dry-run': false, force: false };
  for (const { name } of options) {
    const bare = name.replace(/^no-/, '');
    if (!Object.hasOwn(on, bare)) throw lacking(MV, name);
    on[bare as keyof typeof on] = bare === name;
  }
  const [from, to, more] = operands;
  if (from === undefined || to === undefined) throw new GitUsageError(MV.usage);
  if (more !== undefined) throw lacking(MV, 'args');
  return { from, to, on };
}

/**
 * Where the move goes, for the verb and for the plan of its writes. A directory is entered, through
 * links too; a link named without a `/` at the end is itself the target.
 */
export function moveTarget(
  fs: LinkResolvingFsSync,
  root: string,
  from: string,
  to: string,
  mapPathspec: PathspecMapper,
): { readonly source: string; readonly into: boolean; readonly target: string } {
  const source = from === '' ? '' : mapPathspec(from).replace(/\/+$/, '');
  const typed = mapPathspec(to === '' ? '.' : to).replace(/\/+$/, '');
  const linked =
    !to.endsWith('/') && lstat(fs, normalizePath(joinPath(root, typed)))?.isSymbolicLink === true;
  const into = !linked && reach(fs, root, `./${typed}`).kind === 'dir';
  const target =
    into && source !== '' ? normalizePath(`/${typed}/${source.split('/').pop()}`).slice(1) : typed;
  return { source, into, target };
}

export async function doMv(
  g: Git,
  args: readonly string[],
  ctx: CommandContext,
  root: string,
  mapPathspec: PathspecMapper,
): Promise<number> {
  try {
    const { from, to, on } = parseMv(args);
    const fs = commandFileSystem(ctx);
    const at = (path: string): string => normalizePath(joinPath(root, path));
    const { source, into, target } = moveTarget(fs, root, from, to, mapPathspec);
    const refuse = (why: string, destination = target): GitUsageError =>
      new GitUsageError(`${why}, source=${source}, destination=${destination}`, 128);

    if (!into && to.endsWith('/'))
      throw refuse('destination directory does not exist', `${target}/`);
    if (on['dry-run']) ctx.stdout.write(`Checking rename of '${source}' to '${target}'\n`);
    if (source === '' || !present(fs, at(source))) throw refuse('bad source');
    if (source === target || target.startsWith(`${source}/`))
      throw refuse('can not move directory into itself');
    const tracked = await g.listFiles();
    if (lstat(fs, at(source))?.isDirectory) {
      if (tracked.some((path) => path === source || path.startsWith(`${source}/`)))
        throw lacking(MV, 'directory');
      throw refuse('source directory is empty');
    }
    if (!tracked.includes(source)) throw refuse('not under version control');
    if ((await g.unmergedPaths()).includes(source)) throw refuse('conflicted');
    if (present(fs, at(target))) {
      if (!on.force) throw refuse('destination exists');
      if (lstat(fs, at(target))?.isDirectory) throw refuse('Cannot overwrite');
      if (on.verbose) ctx.stderr.write(`warning: overwriting '${target}'\n`);
    }
    if (on['dry-run'] || on.verbose) ctx.stdout.write(`Renaming ${source} to ${target}\n`);
    if (on['dry-run']) return 0;
    await ctx.assertPortablePaths?.([at(source), at(target)].sort());
    try {
      // rename(2), as git's: the entry itself moves — a link stays a link, the mode stays.
      fs.renameSync(at(source), at(target));
    } catch (error) {
      if (!(error instanceof VfsError)) throw error;
      throw new GitUsageError(`renaming '${source}' failed: ${strerror(error)}`, 128);
    }
    await g.move(source, target);
    return 0;
  } catch (error) {
    if (error instanceof OutsideRepoPathspecError) {
      const { pathspec, root } = error;
      const why = `'${pathspec}' is outside repository at '${root}'`;
      return renderCheckoutOrFatal(new GitUsageError(why, 128), ctx);
    }
    return renderCheckoutOrFatal(error, ctx);
  }
}
