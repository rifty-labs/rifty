function specName(spec: string): string {
  const name = spec.replace(/\/+$/, '');
  return name === '.' ? '' : name;
}

/**
 * A pathspec `spec` matches `path` exactly or as a directory prefix (`<spec>/…`). With `/` at its end
 * it names a directory: what is below it, never a file of that name.
 */
export const pathspecMatch = (path: string, spec: string): boolean => {
  const name = specName(spec);
  if (name === '') return true;
  return path.startsWith(`${name}/`) || (path === name && path === spec);
};

// Keep one slash for directory-only specs. The empty key names the whole tree.
function specKey(spec: string): string {
  const name = specName(spec);
  return name === '' || spec === name ? name : `${name}/`;
}

/** Inverse of pathspecMatch: visit the specs a path can match, including overlapping ones. */
export function selectPaths(
  paths: Iterable<string>,
  specs: readonly string[],
  isSubmodule: (path: string) => boolean,
  noMatch?: (spec: string) => void,
): Set<string> {
  const matched = new Map<string, boolean>();
  for (const spec of specs) matched.set(specKey(spec), false);
  const selected = new Set<string>();
  for (const path of paths) {
    const visit = (key: string): void => {
      if (!matched.has(key)) return;
      matched.set(key, true);
      selected.add(path);
    };
    visit('');
    visit(path);
    if (isSubmodule(path)) visit(`${path}/`);
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
      visit(path.slice(0, i));
      visit(path.slice(0, i + 1));
    }
  }
  if (noMatch) for (const spec of specs) if (!matched.get(specKey(spec))) noMatch(spec);
  return selected;
}

/** A submodule is a directory to a pathspec. */
export const named = ({ filepath, mode }: { filepath: string; mode: number }): string =>
  mode === 0o160000 ? `${filepath}/` : filepath;

/** First pathspec matching no path in `files` (for the PathspecError message). */
export function firstUnmatched(specs: string[], files: string[]): string {
  return specs.find((s) => !files.some((p) => pathspecMatch(p, s))) ?? specs[0] ?? '';
}
