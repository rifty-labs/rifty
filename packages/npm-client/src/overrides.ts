/**
 * The project's `overrides`, in npm's own form (D-005, ADR-0451). A nested object and `$name` are
 * npm's as they stand. In a string of the top level rifty has spellings npm reads otherwise or
 * refuses: `parent>child` keys, a package named without `npm:`, and an override of a direct
 * dependency (npm: EOVERRIDE).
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

/** npm's rules below one package: `.` is the package itself. */
interface Nested {
  [key: string]: string | Nested;
}
const isNested = (value: unknown): value is Nested =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Of package.json's: those of an `OverrideMap`. */
export const withoutNested = (overrides: unknown): unknown =>
  isNested(overrides)
    ? Object.fromEntries(Object.entries(overrides).filter(([, value]) => !isNested(value)))
    : overrides;

/** An `OverrideMap` is not all of this package.json's. */
export const hasNested = ({ overrides }: Readonly<Record<string, unknown>>): boolean =>
  isNested(overrides) && Object.values(overrides).some(isNested);

/** The value as npm reads it, or the package rifty's spelling names. */
function npmSpec(value: string): string {
  const spec = value.trim();
  if (value.startsWith('$')) return value; // npm: of the project's own dependency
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

const addBelow = (rules: Nested, parent: string, child: string, spec: string): void => {
  const above = rules[parent];
  rules[parent] = { ...(typeof above === 'string' ? { '.': above } : above), [child]: spec };
};

const names = (rules: Nested, name: string): boolean =>
  Object.entries(rules).some(
    ([key, below]) => nameOf(key) === name || (isNested(below) && names(below, name)),
  );

/** An override of a twin's name is for the project's own packages: `*` leaves rifty's edge as it is. */
function exemptTwins(rules: Nested): void {
  for (const [name, twin] of TWINS) {
    if (!names(rules, twin)) continue;
    // Where no rule of the project's fits; one further down would stand before the project's own.
    rules[name] ??= {};
    exemptTwin(rules, name, twin);
  }
}

/** In every rule for `name`: npm looks there first for what `name` asks for. */
function exemptTwin(rules: Nested, name: string, twin: string): void {
  for (const [key, value] of Object.entries(rules)) {
    if (isNested(value)) exemptTwin(value, name, twin);
    if (nameOf(key) !== name) continue;
    const below = isNested(value) ? Object.entries(value) : [['.', value] as const];
    const others = below.filter(([child]) => nameOf(child) !== twin);
    rules[key] = { ...Object.fromEntries(others), [twin]: '*' };
  }
}

/** package.json for npm: `overrides` in its form, applied to the direct dependencies too. */
export function withNpmOverrides(
  manifest: Readonly<Record<string, unknown>>,
  overrides: OverrideMap = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...manifest };
  const forNpm: Nested = {};
  // npm takes the first rule that fits: package.json's order.
  const given = isNested(manifest.overrides) ? structuredClone(manifest.overrides) : {};
  for (const [key, value] of Object.entries({ ...given, ...overrides })) {
    if (isNested(value)) {
      const above = forNpm[key];
      forNpm[key] = above === undefined ? value : { ...(isNested(above) ? above : {}), ...value };
      continue;
    }
    const spec = npmSpec(value);
    const { parent, child: name } = keyParts(key);
    if (parent !== undefined) {
      addBelow(forNpm, parent, name, spec);
      if (parent !== manifest.name) continue;
    }
    const below = forNpm[name];
    if (parent === undefined) forNpm[name] = isNested(below) ? { ...below, '.': spec } : spec;
    if (spec === '' || spec === '*' || spec.startsWith('$')) continue;
    for (const section of SECTIONS) {
      const listed = out[section] as Readonly<Record<string, string>> | undefined;
      if (listed?.[name] !== undefined) out[section] = { ...listed, [name]: spec };
    }
  }
  if (Object.keys(forNpm).length === 0) return out;
  exemptTwins(forNpm);
  out.overrides = forNpm;
  return out;
}
