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
 * Only `:(glob)` confines * and ? to one component. `prefix` comes from the cwd. */
export function readPathPattern(
  path: string,
  prefix: string,
  glob: boolean,
): (file: string) => boolean {
  const suffix = path.slice(prefix.length);
  const pieces = /[*?[\\]/.test(suffix) ? readPattern(byteText(suffix), false, glob) : undefined;
  return (file) =>
    pathspecMatch(file, path) ||
    (!!pieces && file.startsWith(prefix) && take(pieces, byteText(file.slice(prefix.length)), 0));
}

export const specMatches = (path: string, specs: string[]): boolean =>
  specs.some((s) => pathspecMatch(path, s));

export function selects(specs: string[] | ((path: string) => boolean), path: string): boolean {
  return typeof specs === 'function' ? specs(path) : !specs.length || specMatches(path, specs);
}
