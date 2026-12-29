/** Paths that git may read as patterns. */
import {
  type BracketPath,
  type PathPicker,
  type makeGit,
  pathspecMatch,
  readPathPattern,
} from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import type { PathspecMapper } from './_git-checkout.ts';
import { storageFailureOr } from './_git-errors.ts';
import { hasGlobMeta, patternSource } from './_glob.ts';
import { escapeRegExp } from './_shared.ts';

type Git = ReturnType<typeof makeGit>;

const segmentsOf = (path: string): string[] =>
  path.split('/').filter((name) => name !== '' && name !== '.');

/** Brackets around plain names, as in `app/[slug]/page.tsx`: none of them matches a `/`, as `[.-z]` does. */
const onlyNames = (path: string): boolean =>
  !/[*?]|\[[!^]|\[:|\[[^\]]*[ -.]-/.test(path) && segmentsOf(path).some(hasGlobMeta);

/** What git reads otherwise than as the name of a file. */
export const isPattern = (path: string): boolean =>
  path.startsWith(':') || path.includes('\\') || (hasGlobMeta(path) && !onlyNames(path));

export function assertNoPattern(path: string, verb: string): void {
  if (isPattern(path)) throw new NotImplementedError(`git.${verb}.glob-pathspec`);
}

/**
 * `app/[slug]/page.tsx` is the file of that name. git takes `app/s/page.tsx` too: where the index, a
 * tree of `revisions` or, for `disk`, the worktree has such a one, the command is refused. `ignored`: also
 * where a rule covers it.
 */
export async function assertOnlyNamed(
  g: Git,
  verb: string,
  typed: readonly string[],
  mapPathspec: PathspecMapper,
  from: Known = {},
): Promise<void> {
  const [other] = await alsoNamed(g, verb, typed, mapPathspec, from);
  if (other)
    throw new NotImplementedError(`git.${verb}.glob-pathspec`, `${other[0]} is also ${other[1]}`);
}

interface Known {
  readonly revisions?: readonly string[];
  readonly disk?: true | 'ignored';
}

/** The other files that the names with brackets take: the name as typed and the path from the root. */
export async function alsoNamed(
  g: Git,
  verb: string,
  typed: readonly string[],
  mapPathspec: PathspecMapper,
  from: Known = {},
): Promise<[typed: string, other: string][]> {
  const bracketed = typed.filter((path) => hasGlobMeta(path) && !path.endsWith('/'));
  if (bracketed.length === 0) return [];
  const known = [await g.listNamed()];
  if (from.disk) {
    const status = await g.status({ ignored: from.disk === 'ignored' });
    // add matches the index and disk. The old name of a move may be in HEAD alone.
    known.push(
      status
        .filter((row) => verb !== 'add' || row.kind !== 'supported' || row.status !== '100')
        .map(({ filepath }) => filepath),
    );
  }
  for (const revision of from.revisions ?? []) {
    // The command itself says what is wrong with a revision.
    const oid = await g.resolveRevision(revision).catch(storageFailureOr(undefined));
    if (oid === undefined) continue;
    known.push((await g.changedFiles(undefined, oid, [], false)).map((f) => f.filepath));
  }
  // A submodule has a `/` at its end.
  const all = known.flat().map((name) => name.replace(/\/$/, ''));
  const others: [string, string][] = [];
  for (const each of bracketed) {
    const { path, level } = bracketsOf(each, mapPathspec, verb);
    const names = segmentsOf(path);
    const source = names.map((name, at) =>
      at < level ? escapeRegExp(name) : patternSource(name, { path: true, git: true }),
    );
    const pattern = new RegExp(`^${source.join('/')}$`, 'u');
    for (const name of new Set(all))
      if (name !== path && pattern.test(name)) others.push([each, name]);
  }
  return others;
}

/** The first of its names with brackets. The directory the command runs in may have some too, and is no pattern. */
function bracketsOf(typed: string, mapPathspec: PathspecMapper, verb: string) {
  const path = mapPathspec(typed);
  const names = segmentsOf(typed);
  const first = names.findIndex(hasGlobMeta);
  if (names.includes('..', first)) throw new NotImplementedError(`git.${verb}.glob-pathspec`);
  const level = segmentsOf(path).length - (names.length - first);
  return { path, level, name: names[first] as string };
}

export function logPath(typed: string, mapPathspec: PathspecMapper): string | BracketPath {
  const path = mapPathspec(typed);
  // `a/` is a directory only, and no pattern: those match whole names of files.
  if (typed.endsWith('/')) return `${path.replace(/\/*$/, '')}/`;
  if (!hasGlobMeta(typed)) return path;
  const { level, name } = bracketsOf(typed, mapPathspec, 'log');
  const source = patternSource(name, { path: true, git: true });
  return { path, level, pattern: new RegExp(`^${source}$`, 'u') };
}

/** Git applies exclusions to the union of the other paths. An exclusion alone
 * starts with the command's default scope: cwd for ls-files, repo for diff and status. */
export function readPaths(verb: string, typed: readonly string[], map: PathspecMapper) {
  const include: ((file: string, tree?: boolean) => boolean)[] = [];
  const exclude: typeof include = [];
  const whole: typeof include = [];
  const leading: typeof include = [];
  const [included, excluded] = [new Set<string>(), new Set<string>()];
  const paths: string[] = [];
  for (const operand of typed) {
    let raw = operand;
    let top = false;
    let glob = false;
    let negative = false;
    if (raw.startsWith(':')) {
      const long = /^:\(([^)]*)\)/.exec(raw);
      if (long) {
        for (const magic of (long[1] ?? '').split(',')) {
          if (magic === 'glob') glob = true;
          else if (magic === 'exclude') negative = true;
          else if (magic === 'top') top = true;
          else if (magic)
            throw new NotImplementedError(`git.${verb}.pathspec.${magic.split(':')[0]}`);
        }
        raw = raw.slice(long[0].length);
      } else {
        const short = /^:([/!^]*):?/.exec(raw);
        const flags = short?.[1] ?? '';
        top = flags.includes('/');
        negative = /[!^]/.test(flags);
        // Not closed, or a character that git keeps for magic to come.
        if (/^:(\(|[/!^]*["#%&',;<=>@_`~-])/.test(raw))
          throw new NotImplementedError(`git.${verb}.pathspec.magic`);
        raw = raw.slice(short?.[0].length);
      }
    }
    // To git `:/.` is nothing, `:/` is all.
    const nothing = top && /^\.(\/\.?)*$/.test(raw);
    if (operand) raw ||= '.';
    const path = top ? raw : map(raw);
    paths.push(path);
    const suffix = normalizePath(raw)
      .replace(/^(\.\.\/)+/, '')
      .replace(/^\//, '');
    const prefix =
      top || raw.startsWith('/')
        ? ''
        : path.slice(0, Math.max(0, path.replace(/\/$/, '').length - suffix.length));
    const takes = nothing ? () => false : readPathPattern(path, prefix, glob);
    (negative ? exclude : include).push(takes);
    (negative ? excluded : included).add(path);
    if (negative) continue;
    const wild = path.search(/[*?[\\]/);
    const start = wild < 0 ? path : path.slice(0, wild);
    // Matched as a pattern or by its own name, the directory is asked for whole.
    const typedWild = /[*?[\\]/.test(path.slice(prefix.length));
    whole.push((dir) => dir === path || (typedWild && takes(dir)));
    leading.push(
      (dir) => !takes(dir) && (start.startsWith(dir) || (wild >= 0 && dir.startsWith(start))),
    );
  }
  const scope = verb === 'ls-files' ? map('.') : '.';
  const excludes = (file: string) => exclude.some((t) => t(file));
  /** A submodule answers to `sub/` too, to no pattern with a slash at its end. */
  const matches: PathPicker = (file, submodule = false, tree = false) => {
    const any = (tests: typeof include, names: Set<string>) =>
      tests.some((t) => t(file, tree)) || (submodule && names.has(`${file}/`));
    return (
      (include.length ? any(include, included) : pathspecMatch(file, scope)) &&
      !any(exclude, excluded)
    );
  };
  /** Untracked `dir/` is listed file by file: some path may name only a part of it. */
  const enters = (dir: string) => !whole.some((t) => t(dir)) && leading.some((t) => t(dir));
  return { matches, excludes, enters, paths };
}

/** `path` as seen from the directory `from`, both from the root of the repository. */
export function relative(from: string, path: string): string {
  if (from === '.') return path;
  const [here, there] = [from.split('/'), path.split('/')];
  let same = 0;
  while (same < here.length && here[same] === there[same]) same++;
  return '../'.repeat(here.length - same) + there.slice(same).join('/') || './';
}

/** Publish one complete repo-relative path set as deterministic absolutes. */
export async function assertRepoPaths(
  assertion: CommandContext['assertPortablePaths'],
  root: string,
  paths: Iterable<string>,
): Promise<void> {
  if (assertion === undefined) return;
  const absolute = [...new Set(paths)].map((path) => normalizePath(joinPath(root, path))).sort();
  await assertion(absolute);
}
