/** Paths of `git log` and `git diff` that git may read as patterns. */
import type { BracketPath } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { PathspecMapper } from './_git-checkout.ts';
import { hasGlobMeta, patternSource } from './_glob.ts';

const segmentsOf = (path: string): string[] =>
  path.split('/').filter((name) => name !== '' && name !== '.');

/** Brackets around plain names, as in `app/[slug]/page.tsx`: none of them matches a `/`. */
const onlyNames = (path: string): boolean =>
  !/[*?]|\[[!^]|\[:|[ -.]-/.test(path) && segmentsOf(path).some(hasGlobMeta);

export function assertNoPattern(path: string, verb: 'log' | 'diff'): void {
  if (path.startsWith(':') || path.includes('\\') || (hasGlobMeta(path) && !onlyNames(path)))
    throw new NotImplementedError(`git.${verb}.glob-pathspec`);
}

export function logPath(typed: string, mapPathspec: PathspecMapper): string | BracketPath {
  const path = mapPathspec(typed);
  // `a/` is a directory only, and no pattern: those match whole names of files.
  if (typed.endsWith('/')) return `${path.replace(/\/*$/, '')}/`;
  if (!hasGlobMeta(typed)) return path;
  const names = segmentsOf(typed);
  const first = names.findIndex(hasGlobMeta);
  if (names.includes('..', first)) throw new NotImplementedError('git.log.glob-pathspec');
  // The directory the command runs in may have brackets too, and is no pattern.
  const level = segmentsOf(path).length - (names.length - first);
  const source = patternSource(names[first] as string, { path: true });
  return { path, level, pattern: new RegExp(`^${source}$`, 'u') };
}
