// Upstream joins POSIX names with Windows separators and normalizes drive-relative
// paths (e.g. C:./file becomes C:file). Neither proves a literal subtree.
export function isAmbiguousStatusPath(relative: string): boolean {
  return relative.includes('\\') || /^[A-Za-z]:/.test(relative);
}

export const pathspecRoot = (spec: string): string => spec.replace(/\/+$/, '');

/** A pathspec `spec` matches `path` exactly or as a directory prefix (`<spec>/…`). */
export const pathspecMatch = (path: string, spec: string): boolean => {
  const normalized = pathspecRoot(spec);
  if (normalized === '' || normalized === '.') return true;
  return path === normalized || path.startsWith(`${normalized}/`);
};

/** First pathspec matching no path in `files` (for the PathspecError message). */
export function firstUnmatched(specs: string[], files: string[]): string {
  return specs.find((s) => !files.some((p) => pathspecMatch(p, s))) ?? specs[0] ?? '';
}
