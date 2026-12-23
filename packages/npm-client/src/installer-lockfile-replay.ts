import { lockfilePathBareName, pinnedEntryForParent } from './installer-lockfile-reader.ts';
import { withRecipePackages } from './internal/shadow/planner.ts';
import type { Lockfile, LockfileEntry, RootLockfileDependencyMaps } from './linker.ts';
import type { VersionManifest } from './registry.ts';
import { matchesRange } from './semver.ts';

export interface LockfilePathTranslation {
  readonly recordedPrefix: string;
  readonly actualPrefix: string;
}

/** Longest-prefix rewrite of a recorded lockfile path into the actual tree
 * path after mixed replay relocated a retained parent. */
export function translateRecordedInstallPath(
  installPath: string,
  translations: readonly LockfilePathTranslation[],
): string {
  let match: LockfilePathTranslation | undefined;
  for (const candidate of translations) {
    if (
      (installPath === candidate.recordedPrefix ||
        installPath.startsWith(`${candidate.recordedPrefix}/node_modules/`)) &&
      (match === undefined || candidate.recordedPrefix.length > match.recordedPrefix.length)
    ) {
      match = candidate;
    }
  }
  return match === undefined
    ? installPath
    : `${match.actualPrefix}${installPath.slice(match.recordedPrefix.length)}`;
}

type EdgeKind = 'dev' | 'optional' | 'peer';

/** Paths the lock's own edges reach from the project, as npm walks them; `skipping` leaves out the
 * edges of those kinds. Bundled copies are reached with their owner. */
function reachableLockfilePaths(
  lockfile: Lockfile,
  skipping: readonly EdgeKind[] = [],
): ReadonlySet<string> {
  const reached = new Set(['']);
  for (const parentPath of reached) {
    const entry = lockfile.packages[parentPath];
    if (entry === undefined) continue;
    const kinds = new Map<string, readonly EdgeKind[]>();
    for (const name of Object.keys(entry.devDependencies ?? {})) kinds.set(name, ['dev']);
    for (const name of Object.keys(entry.peerDependencies ?? {}))
      kinds.set(
        name,
        entry.peerDependenciesMeta?.[name]?.optional ? ['peer', 'optional'] : ['peer'],
      );
    for (const name of Object.keys(entry.dependencies ?? {})) kinds.set(name, []);
    for (const name of Object.keys(entry.optionalDependencies ?? {})) kinds.set(name, ['optional']);
    for (const [name, edge] of kinds) {
      if (edge.some((kind) => skipping.includes(kind))) continue;
      const hit = pinnedEntryForParent(lockfile, name, parentPath);
      if (hit !== undefined) reached.add(hit.installPath);
    }
  }
  return reached;
}

/** A full replay leaves nothing out but what the lock's edges still explain. */
export function assertLockfileReplayCoverage(
  lockfile: Lockfile,
  installedPaths: ReadonlySet<string>,
): void {
  const reachable = reachableLockfilePaths(lockfile);
  const unreachedEntries = Object.entries(lockfile.packages)
    .filter(
      ([path, entry]) =>
        entry.inBundle !== true &&
        entry.riftyShadowRecipe === undefined &&
        !installedPaths.has(path) &&
        !reachable.has(path),
    )
    .map(([path]) => path);
  if (unreachedEntries.length === 0) return;

  const preview = unreachedEntries.slice(0, 20).join(', ');
  throw Object.assign(
    new Error(
      `EBROKENLOCK: lockfile contains ${unreachedEntries.length} unreached-entries (${preview}${
        unreachedEntries.length > 20 ? ', …' : ''
      }). Delete the lockfile and re-install.`,
    ),
    {
      code: 'EBROKENLOCK' as const,
      reason: 'unreached-entries' as const,
      unreachedEntries,
    },
  );
}

/**
 * The lock after an install over `source`, as written: `packages` is npm's record, which changes
 * only where this install resolved a package anew or removed its last parent; what a recipe
 * installs beside or instead of it goes to `rifty.packages`. `installed` is the lock of what is in
 * `node_modules`; at `coveredPaths` that is a substitute for the package `source` pins. `npm ci`
 * (`frozen`) only adds a recipe `source` does not name.
 */
export function updateSourceLockfile(
  source: Lockfile,
  installed: Lockfile,
  coveredPaths: ReadonlySet<string>,
  frozen: boolean,
  manifestOf: (name: string, version: string) => VersionManifest | undefined,
): Lockfile {
  const recorded = withRecipePackages(source).packages;
  const isRecorded = ([path, entry]: [string, LockfileEntry]) =>
    recorded[path]?.riftyShadowRecipe === entry.riftyShadowRecipe && path in recorded;
  if (frozen && Object.entries(installed.packages).every(isRecorded)) return source;

  const packages = { ...source.packages };
  const own: Lockfile['packages'] = {};
  // npm records no version for a project that has none.
  const version = source.version && installed.version;
  const root = { ...NO_EDGES, ...installed.packages[''], version };
  const rootChanged =
    version !== source.version || !lockfileRootMatchesRequest(source, installed.packages['']!);
  if (!frozen && rootChanged) packages[''] = { ...source.packages[''], ...root };
  for (const [path, entry] of Object.entries(installed.packages)) {
    const before = source.packages[path];
    const covered = coveredPaths.has(path);
    // A plain redirect (bcrypt) is planned anew each time; a recipe's trace needs its entry.
    if (path === '' || (covered && !entry.riftyShadowRecipe)) continue;
    if (before && (covered || samePackage(before, entry))) {
      // A recipe installs the package without the optional ones npm records.
      if (
        before.riftyShadowRecipe !== entry.riftyShadowRecipe ||
        !sameStringRecord(before.optionalDependencies, entry.optionalDependencies)
      )
        own[path] = entry;
      continue;
    }
    packages[path] = withNpmFacts(
      entry,
      manifestOf(entry.name ?? lockfilePathBareName(path), entry.version),
    );
    for (const [name, range] of Object.entries({
      ...entry.optionalDependencies,
      ...entry.dependencies,
    })) {
      // The old copy stays only as a skipped optional's record.
      const nested = `${path}/node_modules/${name}`;
      const pin = installed.packages[nested] ? undefined : packages[nested]?.version;
      if (pin && (entry.dependencies?.[name] !== undefined || !matchesRange(pin, range)))
        delete packages[nested];
    }
  }
  const lockfile = { ...source, packages };
  const reachable = reachableLockfilePaths(lockfile);
  const changed = Object.keys(packages).some(
    (path) => reachable.has(path) && packages[path] !== source.packages[path],
  );
  for (const [path, entry] of Object.entries(installed.packages)) {
    if (!(path in packages) || reachable.has(path)) continue;
    // A lock an earlier rifty wrote has it here until the lock changes.
    if (path in source.packages && !changed) continue;
    own[path] = entry;
    delete packages[path];
  }
  // Without a trace when a companion is all rifty added.
  const rifty = (
    Object.keys(own).length > 0 ? { ...installed.rifty, packages: own } : installed.rifty
  ) as Lockfile['rifty'];
  if (!changed) return asWritten({ ...source, packages, rifty });

  const without = (...kinds: EdgeKind[]) => reachableLockfilePaths(lockfile, kinds);
  const [notDev, notOptional, notPeer] = [without('dev'), without('optional'), without('peer')];
  const production = without('dev', 'optional');
  for (const [path, entry] of Object.entries(packages)) {
    if (installed.packages[path]?.inBundle) continue;
    if (!reachable.has(path)) {
      if (!Object.hasOwn(installed.packages, path)) delete packages[path];
      continue;
    }
    const [dev, optional] = [!notDev.has(path), !notOptional.has(path)];
    packages[path] = {
      ...entry,
      dev: dev || undefined,
      optional: optional || undefined,
      devOptional: (!dev && !optional && !production.has(path)) || undefined,
      peer: !notPeer.has(path) || undefined,
    };
  }
  return asWritten({ ...lockfile, version, rifty });
}

/** A field set to `undefined` above is an absent one. */
const asWritten = (lockfile: Lockfile): Lockfile => JSON.parse(JSON.stringify(lockfile));

/** `resolved` included: a recipe's trace names the address its substitute came from. The files of
 * a recipe's own entry have none. */
function samePackage(before: LockfileEntry, entry: LockfileEntry): boolean {
  if (before.version !== entry.version || entry.riftyShadowRecipe)
    return before.version === entry.version;
  return (
    before.name === entry.name &&
    before.resolved === entry.resolved &&
    (!before.integrity || !entry.integrity || before.integrity === entry.integrity)
  );
}

/** What npm records of a package beside the facts rifty resolves by. */
function withNpmFacts(entry: LockfileEntry, manifest: VersionManifest | undefined): LockfileEntry {
  const { license, engines, deprecated, libc, peerDependenciesMeta } = manifest ?? {};
  const funding =
    typeof manifest?.funding === 'string' ? { url: manifest.funding } : manifest?.funding;
  const dependencies = Object.keys(entry.dependencies ?? {}).length
    ? entry.dependencies
    : undefined;
  const facts = { license, engines, deprecated, libc, peerDependenciesMeta, funding };
  return { ...entry, ...facts, dependencies };
}

const NO_EDGES = {
  dependencies: undefined,
  devDependencies: undefined,
  optionalDependencies: undefined,
};

export function lockfileRootMatchesRequest(
  lockfile: Lockfile,
  request: Partial<RootLockfileDependencyMaps>,
): boolean {
  const root = lockfile.packages[''];
  return (
    root !== undefined &&
    sameStringRecord(root.dependencies, request.dependencies) &&
    sameStringRecord(root.devDependencies, request.devDependencies) &&
    sameStringRecord(root.optionalDependencies, request.optionalDependencies)
  );
}

function sameStringRecord(
  actual: Readonly<Record<string, string>> | undefined,
  expected: Readonly<Record<string, string>> | undefined,
): boolean {
  const actualEntries = Object.entries(actual ?? {}).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const expectedEntries = Object.entries(expected ?? {}).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return (
    actualEntries.length === expectedEntries.length &&
    actualEntries.every(
      ([name, range], index) =>
        name === expectedEntries[index]?.[0] && range === expectedEntries[index]?.[1],
    )
  );
}

export function malformedLockfileEntry(
  packageName: string,
  installPath: string,
  field: string,
): Error & { code: 'EBROKENLOCK'; packageName: string; reason: 'malformed-entry' } {
  return Object.assign(
    new Error(
      `EBROKENLOCK: lockfile entry for '${packageName}' at '${installPath}' has malformed ${field}. Delete the lockfile and re-install.`,
    ),
    {
      code: 'EBROKENLOCK' as const,
      packageName,
      reason: 'malformed-entry' as const,
    },
  );
}

export function lockfileStringMap(
  value: unknown,
  field: string,
  packageName: string,
  installPath: string,
): Record<string, string> {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw malformedLockfileEntry(packageName, installPath, field);
  }
  const result: Record<string, string> = {};
  for (const [name, range] of Object.entries(value as Record<string, unknown>)) {
    if (typeof range !== 'string') throw malformedLockfileEntry(packageName, installPath, field);
    result[name] = range;
  }
  return result;
}

export function lockfileStringArray(
  value: unknown,
  field: string,
  packageName: string,
  installPath: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw malformedLockfileEntry(packageName, installPath, field);
  }
  return [...value];
}

/** Optional-dependency warn messages, verbatim across sources. A platform-native
 * optional sibling is EXPECTED to skip (ADR-0051) and is phrased as such so a
 * pack of bindings does not read as a wall of install errors. `EBROKENLOCK
 * missing-entry` (`npm ci`: `EUSAGE`) on an optional edge = npm dropped a failed
 * optional at write time → warn-and-skip (npm parity); other reasons, path
 * conflicts, and tar corruption stay loud. */
export function warnOptional(
  desc: { depName: string; depRange: string; parentName: string },
  err: unknown,
): void {
  const code = (err as { code?: unknown })?.code;
  const reason = (err as { reason?: unknown })?.reason;
  if (
    ((code === 'EBROKENLOCK' || code === 'EUSAGE') && reason !== 'missing-entry') ||
    code === 'EINSTALLPATHCONFLICT' ||
    code === 'EINVALIDPACKAGETAR'
  ) {
    throw err;
  }
  if (code === 'ENATIVEUNSUPPORTED') {
    console.warn(
      `npm: skipped optional native dependency ${desc.depName}@${desc.depRange} (expected — rifty runs JS+WASI only, ADR-0051)`,
    );
    return;
  }
  if (code === 'EBADPLATFORM') {
    const os = (err as { os?: unknown }).os;
    console.warn(
      `npm: skipped optional dependency ${desc.depName}@${desc.depRange} (os: ${JSON.stringify(os)})`,
    );
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  console.warn(
    `optional dependency ${desc.depName}@${desc.depRange} of ${desc.parentName} could not be installed: ${message}`,
  );
}
