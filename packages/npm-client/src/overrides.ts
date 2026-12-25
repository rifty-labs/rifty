/**
 * The project's `overrides`, in npm's own form (D-005, ADR-0451). rifty has spellings npm reads
 * otherwise or refuses: `parent>child` keys, a package named without `npm:`, and an override of a
 * direct dependency (npm: EOVERRIDE).
 * TODO(backlog: npm-client/overrides-rifty-dialect-vs-npm)
 */
import { internalsShims } from '@riftydev/shadow-registry';
import { builtinShadowSubstitutionCatalog } from '@riftydev/shadow-registry/internal';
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
    ([key, value]) => keyParts(key).child === name && /^npm:/i.test(npmSpec(value)),
  );
}

/** The packages overrides name for the places of others: no native gate (ADR-0051). */
export function replacements(overrides: OverrideMap | undefined): ReadonlySet<string> {
  const names = Object.values(overrides ?? {}).map((value) => parseNpmAlias(npmSpec(value))?.name);
  return new Set(names.filter((name) => name !== undefined));
}

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

/** Packages by what rifty installs beside them. */
const TWINS: readonly (readonly [string, string])[] = [
  ...builtinShadowSubstitutionCatalog.recipes.flatMap(({ trigger, acquisition }) =>
    acquisition.kind === 'registry' ? [[trigger.name, acquisition.name] as const] : [],
  ),
  ...Object.entries(internalsShims).flatMap(([name, { companions = {} }]) =>
    Object.keys(companions).map((companion) => [name, companion] as const),
  ),
];

/** `parent>child`; a `>` of the range in npm's `name@>=1` parts nothing. */
function keyParts(key: string): { parent: string | undefined; child: string } {
  const [, parent, child = key] = /^(@?[^@>]+(?:@[^>\s|]+)?)>(.+)$/.exec(key) ?? [];
  return { parent, child };
}

/** The package of `[parent>]name[@range]`. */
const nameOf = (key: string) => /^@?[^@]+/.exec(keyParts(key).child)?.[0];

/** package.json for npm: `overrides` in its form, applied to the direct dependencies too. */
export function withNpmOverrides(
  manifest: Readonly<Record<string, unknown>>,
  overrides: OverrideMap | undefined,
): Record<string, unknown> {
  if (overrides === undefined) return { ...manifest };
  const out: Record<string, unknown> = { ...manifest };
  const forNpm: Record<string, string | Record<string, string>> = {};
  const addBelow = (parent: string, child: string, spec: string) => {
    const above = forNpm[parent];
    forNpm[parent] = { ...(typeof above === 'string' ? { '.': above } : above), [child]: spec };
  };
  for (const [key, value] of Object.entries(overrides)) {
    const spec = npmSpec(value);
    const { parent, child: name } = keyParts(key);
    if (parent !== undefined) {
      addBelow(parent, name, spec);
      if (parent !== manifest.name) continue;
    }
    const below = forNpm[name];
    if (parent === undefined)
      forNpm[name] = typeof below === 'object' ? { ...below, '.': spec } : spec;
    if (spec === '' || spec === '*') continue;
    for (const section of SECTIONS) {
      const listed = out[section] as Readonly<Record<string, string>> | undefined;
      if (listed?.[name] !== undefined) out[section] = { ...listed, [name]: spec };
    }
  }
  // An override of a twin's name is for the project's own packages: `*` leaves rifty's edge as it is.
  for (const [name, twin] of TWINS) {
    if (!Object.keys(overrides).some((key) => nameOf(key) === twin)) continue;
    const rules = Object.keys(forNpm).filter((key) => nameOf(key) === name);
    for (const rule of new Set([...rules, name])) addBelow(rule, twin, '*');
  }
  out.overrides = forNpm;
  return out;
}
