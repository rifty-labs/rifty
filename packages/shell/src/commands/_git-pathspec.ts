/** Paths that git may read as patterns. */
import type { BracketPath, makeGit } from '@riftydev/git';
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
  from: { readonly revisions?: readonly string[]; readonly disk?: true | 'ignored' } = {},
): Promise<void> {
  const bracketed = typed.filter((path) => hasGlobMeta(path) && !path.endsWith('/'));
  if (bracketed.length === 0) return;
  const known = [await g.listNamed()];
  if (from.disk) {
    const status = await g.status({ ignored: from.disk === 'ignored' });
    known.push(status.map(({ filepath }) => filepath));
  }
  for (const revision of from.revisions ?? []) {
    // The command itself says what is wrong with a revision.
    const oid = await g.resolveRevision(revision).catch(storageFailureOr(undefined));
    if (oid === undefined) continue;
    known.push((await g.changedFiles(undefined, oid, [], false)).map((f) => f.filepath));
  }
  // A submodule has a `/` at its end.
  const all = known.flat().map((name) => name.replace(/\/$/, ''));
  for (const each of bracketed) {
    const { path, level } = bracketsOf(each, mapPathspec, verb);
    const names = segmentsOf(path);
    const source = names.map((name, at) =>
      at < level ? escapeRegExp(name) : patternSource(name, { path: true, git: true }),
    );
    const pattern = new RegExp(`^${source.join('/')}$`, 'u');
    const other = all.find((name) => name !== path && pattern.test(name));
    if (other)
      throw new NotImplementedError(`git.${verb}.glob-pathspec`, `${each} is also ${other}`);
  }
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
