const FIRST = ['name', 'version', 'lockfileVersion', 'resolved', 'integrity', 'requires'];

/** A lock composed in a test, as npm writes it: paths and fields in its order, a final newline. */
export function npmLockText(lock: {
  readonly packages: Readonly<Record<string, { readonly riftyShadowRecipe?: string }>>;
}): string {
  const packages = Object.fromEntries(
    Object.entries(lock.packages)
      .sort(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([path, { riftyShadowRecipe, ...entry }]) => [
        path,
        { ...inNpmOrder(entry), ...(riftyShadowRecipe && { riftyShadowRecipe }) },
      ]),
  );
  return `${JSON.stringify({ ...lock, packages }, null, 2)}\n`;
}

/** npm's few first, then plain values and arrays, then objects; each kind by name. */
function inNpmOrder(entry: object): object {
  const rank = (key: string, value: unknown) =>
    FIRST.includes(key)
      ? FIRST.indexOf(key)
      : FIRST.length + (typeof value === 'object' && !Array.isArray(value) ? 1 : 0);
  return Object.fromEntries(
    Object.entries(entry).sort(
      ([a, x], [b, y]) => rank(a, x) - rank(b, y) || a.localeCompare(b, 'en'),
    ),
  );
}
