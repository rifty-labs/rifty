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
  readonly from: readonly string[];
  readonly to: string;
  readonly on: { verbose: boolean; 'dry-run': boolean; force: boolean; k: boolean };
}

export function parseMv(args: readonly string[]): MvPlan {
  const { options, operands } = parseOptions(MV, args.slice(1));
  const on = { verbose: false, 'dry-run': false, force: false, k: false };
  for (const { name } of options) {
    const bare = name.replace(/^no-/, '');
    if (!Object.hasOwn(on, bare)) throw lacking(MV, name);
    on[bare as keyof typeof on] = bare === name;
  }
  const to = operands.pop();
  if (to === undefined || operands.length === 0) throw new GitUsageError(MV.usage);
  return { from: operands, to, on };
}

interface Move {
  readonly source: string;
  readonly target: string;
}

/** A path that git ends with a `/` where a `/` typed at the end is passed over. */
const DOTS = /(^|\/)\.\.?\/*$/;

/** With a `/` at the end also a link to one. */
const isDirectoryAt = (fs: LinkResolvingFsSync, root: string, path: string): boolean =>
  path.endsWith('/')
    ? reach(fs, root, `./${path}`).kind === 'dir'
    : lstat(fs, normalizePath(joinPath(root, path)))?.isDirectory === true;

/** `.git` and its other names on Windows disks: `git~1`, `.git. `, and `\` for `/`. */
const GIT_DIR = /(^|[\\/])(\.git|git~1)[. ]*(:[^\\/]*)?([\\/]|$)/i;

/** Whether `path` stands in a `.git`, by name or through links; a link at its end is not followed. */
function isInGitDir(fs: LinkResolvingFsSync, root: string, path: string): boolean {
  const [name = '', ...above] = path.replace(/\/+$/, '').split('/').reverse();
  if (GIT_DIR.test(path)) return true;
  const parent = reach(fs, root, `./${above.reverse().join('/')}`);
  const gitdir = reach(fs, root, './.git');
  if (parent.kind !== 'dir' || gitdir.kind !== 'dir') return false;
  const place = joinPath(parent.path, name);
  const below = place.startsWith(`${root}/`) ? place.slice(root.length) : place;
  return GIT_DIR.test(below) || `${place}/`.startsWith(`${gitdir.path}/`);
}

/**
 * What goes where, for the verb and for the plan of its writes. A directory is entered, through links
 * too; a link named without a `/` at the end is itself the target.
 */
export function movesOf(
  fs: LinkResolvingFsSync,
  root: string,
  { from, to }: Pick<MvPlan, 'from' | 'to'>,
  mapPathspec: PathspecMapper,
): readonly Move[] {
  const sources = from.map((path) => {
    const bare = path.replace(/(.)\/+$/, '$1');
    const source = path === '' ? '' : mapPathspec(bare).replace(/^\.$|\/+$/, '');
    // To git `d/.` and `d/e/..` are `d/`, which has no last name: it finds nothing in it.
    return source !== '' && DOTS.test(path) ? `${source}/` : source;
  });
  const typed = mapPathspec(to === '' ? '.' : to).replace(/\/+$/, '');
  const slash = to.endsWith('/') || DOTS.test(to) ? '/' : '';
  const linked = !slash && lstat(fs, normalizePath(joinPath(root, typed)))?.isSymbolicLink === true;
  const into = !linked && reach(fs, root, `./${typed}`).kind === 'dir';
  if (!into && sources.length > 1)
    throw new GitUsageError(`destination '${typed}${slash}' is not a directory`, 128);
  const inside = normalizePath(`/${typed}`);
  return sources.map((source, i) => {
    const typedFrom = from[i] as string;
    // `z/` is the new name of a directory, or of a link to one; `z/.` is not. git looks for it from
    // the root, wherever it stands.
    const isNewName = !DOTS.test(to) && reach(fs, root, `./${typedFrom}`).kind === 'dir';
    if (!into) return { source, target: `${typed}${isNewName ? '' : slash}` };
    // To git `d/e/..` has the name `..`, there too.
    const isUp = /(^|\/)\.\.\/*$/.test(typedFrom);
    if (isUp && inside === '/') throw new OutsideRepoPathspecError('..', root);
    const target = joinPath(inside, isUp ? '..' : (source.split('/').pop() as string));
    return { source, target: `${target}${/(^|\/)$/.test(source) ? '/' : ''}`.replace(/^\/+/, '') };
  });
}

export async function doMv(
  g: Git,
  args: readonly string[],
  ctx: CommandContext,
  root: string,
  mapPathspec: PathspecMapper,
): Promise<number> {
  try {
    const plan = parseMv(args);
    const { on } = plan;
    const fs = commandFileSystem(ctx);
    const at = (path: string): string => normalizePath(joinPath(root, path));
    const isDirectory = (path: string): boolean => isDirectoryAt(fs, root, path);
    const inGitDir = (path: string): boolean => isInGitDir(fs, root, path);
    const moves = movesOf(fs, root, plan, mapPathspec);
    const tracked = new Set(await g.listFiles());
    const submodules = new Set((await g.listNamed()).filter((name) => name.endsWith('/')));
    const unmerged = new Set(await g.unmergedPaths());
    /** What is left of the line; the files of a directory follow at the end, with it as `within`. */
    const checked: (Move & { within?: Move })[] = [...moves];
    const accepted: typeof checked = [];
    const targets = new Set<string>();
    const refusal = (move: Move & { within?: Move }): string | undefined => {
      const { source, target } = move;
      if (source === '' || !present(fs, at(source))) return 'bad source';
      if (source.endsWith('/') && !isDirectory(source)) return 'bad source';
      if (source === target || target.startsWith(`${source}/`))
        return 'can not move directory into itself';
      if (submodules.has(`${source}/`)) throw lacking(MV, 'submodule');
      if (isDirectory(source)) {
        // No file is `b/`.
        const isThere = target.endsWith('/') ? isDirectory(target) : present(fs, at(target));
        if (target !== '' && isThere) return 'destination already exists';
        if (tracked.has(source)) {
          if (present(fs, at(`${source}/.git`))) throw lacking(MV, 'submodule');
          throw new GitUsageError(`Directory ${source} is in index and no submodule?`, 128);
        }
        const inside = [...tracked].filter((path) => path.startsWith(`${source}/`));
        if (inside.length === 0) return 'source directory is empty';
        for (const path of inside) {
          const moved = `${target.replace(/\/$/, '')}${path.slice(source.length)}`;
          checked.push({ source: path, target: moved, within: move });
        }
        return undefined;
      }
      if (!tracked.has(source)) return 'not under version control';
      if (unmerged.has(source)) return 'conflicted';
      if (target.endsWith('/')) return 'destination directory does not exist';
      if (present(fs, at(target))) {
        if (!on.force) return 'destination exists';
        if (isDirectory(target)) return 'Cannot overwrite';
        if (on.verbose) ctx.stderr.write(`warning: overwriting '${target}'\n`);
      }
      return targets.has(target) ? 'multiple sources for the same target' : undefined;
    };
    for (let i = 0; i < checked.length; i++) {
      const move = checked[i] as (typeof checked)[number];
      const { source, target } = move;
      if (on['dry-run']) ctx.stdout.write(`Checking rename of '${source}' to '${target}'\n`);
      const why = refusal(move);
      if (why === undefined) {
        accepted.push(move);
        if (!isDirectory(source)) targets.add(target);
      } else if (!on.k) {
        throw new GitUsageError(`${why}, source=${source}, destination=${target}`, 128);
      }
    }

    const renamed = accepted.filter(({ within }) => !within);
    for (const { source } of renamed) {
      const above = renamed.find((other) => source.startsWith(`${other.source}/`));
      if (above) {
        const why = `cannot move both '${source}' and its parent directory '${above.source}'`;
        throw new GitUsageError(why, 128);
      }
    }
    // git does both. Here the index, or the stages of the conflict, would be lost.
    if (renamed.some(({ source, target }) => [source, target].some(inGitDir)))
      throw lacking(MV, 'into-git-dir');
    const entries = accepted.filter(({ source }) => tracked.has(source));
    for (const path of unmerged) {
      const isOver = ({ target }: Move) =>
        target.startsWith(`${path}/`) || path.startsWith(`${target}/`);
      if (entries.some(isOver)) throw lacking(MV, 'over-conflict');
    }
    if (!on['dry-run']) {
      const paths = renamed.flatMap(({ source, target }) => [at(source), at(target)]);
      if (paths.length > 0) await ctx.assertPortablePaths?.(paths.sort());
    }
    const failed = new Set<Move>();
    for (const move of accepted) {
      const { source, target, within } = move;
      if (within && failed.has(within)) continue;
      if (on['dry-run'] || on.verbose) ctx.stdout.write(`Renaming ${source} to ${target}\n`);
      if (on['dry-run'] || within) continue;
      try {
        // rename(2), as git's: the entry itself moves — a link stays a link, the mode stays.
        fs.renameSync(at(source), at(target));
      } catch (error) {
        if (!(error instanceof VfsError)) throw error;
        if (!on.k) throw new GitUsageError(`renaming '${source}' failed: ${strerror(error)}`, 128);
        failed.add(move);
      }
    }
    if (on['dry-run']) return 0;
    const moved = entries.filter((move) => !failed.has(move.within ?? move));
    if (moved.length > 0) await g.move(moved.map(({ source, target }) => [source, target]));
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
