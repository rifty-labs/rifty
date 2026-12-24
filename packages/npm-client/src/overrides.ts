/**
 * The project's `overrides`, in npm's own form (D-005, ADR-0451). rifty has spellings npm reads
 * otherwise or refuses: `parent>child` keys, a package named without `npm:`, and an override of a
 * direct dependency (npm: EOVERRIDE).
 * TODO(backlog: npm-client/overrides-rifty-dialect-vs-npm)
 */
import { parseNpmAlias } from './npm-alias.ts';
import { isLooseSemverRange } from './semver.ts';

export interface OverrideMap {
  /** Map from package name (or `parent>child`) to replacement target. */
  [key: string]: string;
}

/** The value as npm reads it, or the package rifty's spelling names. */
function npmSpec(value: string): string {
  const spec = value.trim();
  if (spec === '' || spec === '*' || spec === 'latest' || isLooseSemverRange(spec)) return value;
  if (parseNpmAlias(spec)) return value;
  return `npm:${spec.lastIndexOf('@') > 0 ? spec : `${spec}@*`}`;
}

/** Whether an override puts another package, or the original on purpose, at `name`. */
export function namesPackage(overrides: OverrideMap | undefined, name: string): boolean {
  return Object.entries(overrides ?? {}).some(
    ([key, value]) => key.slice(key.indexOf('>') + 1) === name && /^npm:/i.test(npmSpec(value)),
  );
}

/** The packages overrides name for the places of others: no native gate (ADR-0051). */
export function replacements(overrides: OverrideMap | undefined): ReadonlySet<string> {
  const names = Object.values(overrides ?? {}).map((value) => parseNpmAlias(npmSpec(value))?.name);
  return new Set(names.filter((name) => name !== undefined));
}

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

/** package.json for npm: `overrides` in its form, applied to the direct dependencies too. */
export function withNpmOverrides(
  manifest: Readonly<Record<string, unknown>>,
  overrides: OverrideMap | undefined,
): Record<string, unknown> {
  if (overrides === undefined) return { ...manifest };
  const out: Record<string, unknown> = { ...manifest };
  const forNpm: Record<string, string | Record<string, string>> = {};
  for (const [key, value] of Object.entries(overrides)) {
    const spec = npmSpec(value);
    const cut = key.indexOf('>');
    if (cut > 0) {
      const [parent, child] = [key.slice(0, cut), key.slice(cut + 1)];
      const above = forNpm[parent];
      forNpm[parent] = {
        ...(typeof above === 'string' ? { '.': above } : above),
        [child]: spec,
      };
      if (parent !== manifest.name) continue;
    }
    const name = key.slice(cut + 1);
    const below = forNpm[name];
    if (cut <= 0) forNpm[name] = typeof below === 'object' ? { ...below, '.': spec } : spec;
    if (spec === '' || spec === '*') continue;
    for (const section of SECTIONS) {
      const listed = out[section] as Readonly<Record<string, string>> | undefined;
      if (listed?.[name] !== undefined) out[section] = { ...listed, [name]: spec };
    }
  }
  out.overrides = forNpm;
  return out;
}
