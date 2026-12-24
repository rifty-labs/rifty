/** Versions and ranges as npm reads them: `semver`, always `loose` (ADR-0633). */
import compareVersions from 'semver/functions/compare.js';
import parseVersion from 'semver/functions/parse.js';
import satisfies from 'semver/functions/satisfies.js';
import validRange from 'semver/ranges/valid.js';

const LOOSE = { loose: true } as const;

export interface SemverParts {
  major: number;
  minor: number;
  patch: number;
  pre: string;
}

export function parse(v: string): SemverParts | null {
  const parsed = parseVersion(v, LOOSE);
  if (!parsed) return null;
  const { major, minor, patch, prerelease } = parsed;
  return { major, minor, patch, pre: prerelease.join('.') };
}

export function compare(a: string, b: string): number {
  if (!parseVersion(a, LOOSE) || !parseVersion(b, LOOSE)) return a < b ? -1 : a > b ? 1 : 0;
  return compareVersions(a, b, LOOSE);
}

/** No range, `*` and `latest` admit every version, prereleases included (Arborist `depValid`). */
export function matchesRange(version: string, range: string | undefined | null): boolean {
  const wanted = range?.trim();
  if (!wanted || wanted === '*' || wanted === 'latest') return true;
  return satisfies(version, wanted, LOOSE);
}

/** npm-pick-manifest's reading of a range: `*` leaves prereleases out. */
export function satisfiesRange(version: string, range: string): boolean {
  return satisfies(version, range, LOOSE);
}

/** True when npm reads `spec` as a version or range of the named package, not as a dist-tag. */
export function isLooseSemverRange(spec: string): boolean {
  return validRange(spec, LOOSE) !== null;
}

/** The highest matching version; the first one listed wins among equals. */
export function pickBestVersion(
  versions: readonly string[],
  range: string | undefined | null,
): string | null {
  let best: string | null = null;
  for (const version of versions) {
    if (!matchesRange(version, range)) continue;
    if (best === null || compare(version, best) > 0) best = version;
  }
  return best;
}
