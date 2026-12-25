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
