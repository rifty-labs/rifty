import type { DiffPaths } from './types.ts';
import { byteText, readPattern, take } from './wildmatch.ts';

/**
 * A pathspec `spec` matches `path` exactly or as a directory prefix (`<spec>/…`). With `/` at its end
 * it names a directory: what is below it, never a file of that name.
 */
export const pathspecMatch = (path: string, spec: string): boolean => {
  const name = spec.replace(/\/+$/, '');
  if (name === '' || name === '.') return true;
  return path.startsWith(`${name}/`) || (path === name && path === spec);
};

/** A submodule is a directory to a pathspec. */
export const named = ({ filepath, mode }: { filepath: string; mode: number }): string =>
  mode === 0o160000 ? `${filepath}/` : filepath;

/** First pathspec matching no path in `files` (for the PathspecError message). */
export function firstUnmatched(specs: string[], files: string[]): string {
  return specs.find((s) => !files.some((p) => pathspecMatch(p, s))) ?? specs[0] ?? '';
}

/** Git also tries the literal spelling, including when a bracket expression is valid.
 * Only `:(glob)` confines * and ? to one component. `prefix` comes from the cwd. `tree`: in a commit
 * `app/[slug]/*.js` takes the files of the directory of that very name too. */
export function readPathPattern(
  path: string,
  prefix: string,
  glob: boolean,
): (file: string, tree?: boolean) => boolean {
  const whole = readSuffix(path.slice(prefix.length), glob);
  const inNamed = (file: string): boolean => {
    const at = file.lastIndexOf('/') + 1;
    return (
      at > prefix.length &&
      path.startsWith(file.slice(0, at)) &&
      readSuffix(path.slice(at), glob)(file.slice(at))
    );
  };
  return (file, tree) =>
    pathspecMatch(file, path) ||
    (file.startsWith(prefix) && whole(file.slice(prefix.length))) ||
    (tree === true && inNamed(file));
}

/** The text before the first wildcard is no part of the pattern: `:(glob)src**` goes below `src/`. */
function readSuffix(suffix: string, glob: boolean): (text: string) => boolean {
  const at = suffix.search(/[*?[\\]/);
  const pieces = at < 0 ? undefined : readPattern(byteText(suffix.slice(at)), false, glob);
  if (!pieces) return () => false;
  return (text) =>
    text.startsWith(suffix.slice(0, at)) && take(pieces, byteText(text.slice(at)), 0);
}

export const specMatches = (path: string, specs: string[]): boolean =>
  specs.some((s) => pathspecMatch(path, s));

export function selects(specs: DiffPaths, path: string, submodule = false, tree = false): boolean {
  return typeof specs === 'function'
    ? specs(path, submodule, tree)
    : !specs.length || specMatches(path, specs);
}
