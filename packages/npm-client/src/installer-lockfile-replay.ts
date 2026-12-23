import { lockfilePathBareName, pinnedEntryForParent } from './installer-lockfile-reader.ts';
import { hasInstallScript, requiredDependencyEdges } from './installer-request.ts';
import { withRecipePackages } from './internal/shadow/planner.ts';
import type { Lockfile, LockfileEntry, RootLockfileDependencyMaps } from './linker.ts';
import { normalizePackageBin } from './package-bin.ts';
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

/** Paths the lock's own edges reach from the project, as npm walks them, but for the edges
 * `skips` names. Bundled copies are reached with their owner. */
function reachableLockfilePaths(
  lockfile: Lockfile,
  skips: (kinds: readonly EdgeKind[], parentPath: string, range: string, hit: string) => boolean,
): ReadonlySet<string> {
  const reached = new Set(['']);
  for (const parentPath of reached) {
    const entry = lockfile.packages[parentPath];
    if (entry === undefined) continue;
    const edges = new Map<string, readonly [string, readonly EdgeKind[]]>();
    const add = (map: Readonly<Record<string, string>> | undefined, ...kinds: EdgeKind[]) => {
      for (const [name, range] of Object.entries(map ?? {})) edges.set(name, [range, kinds]);
    };
    // npm's order: the last map to name a package wins.
    add(entry.peerDependencies, 'peer');
    for (const [name, { optional }] of Object.entries(entry.peerDependenciesMeta ?? {}))
      if (optional && edges.has(name)) edges.set(name, [edges.get(name)![0], ['peer', 'optional']]);
    add(entry.dependencies);
    add(entry.optionalDependencies, 'optional');
    add(entry.devDependencies, 'dev');
    for (const [name, [range, kinds]] of edges) {
      const hit = pinnedEntryForParent(lockfile, name, parentPath)?.installPath;
      if (hit !== undefined && !skips(kinds, parentPath, range, hit)) reached.add(hit);
    }
  }
  return reached;
}

/** A full replay leaves nothing out but what the lock's edges still explain. */
export function assertLockfileReplayCoverage(
  lockfile: Lockfile,
  installedPaths: ReadonlySet<string>,
): void {
  const reachable = reachableLockfilePaths(lockfile, () => false);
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
 * (`frozen`) never changes `packages`: it adds a recipe `source` does not name to `rifty`, where
 * the next page load finds it. `version` is package.json's.
 */
export function updateSourceLockfile(
  source: Lockfile,
  installed: Lockfile,
  coveredPaths: ReadonlyMap<string, string>,
  { frozen, version }: { readonly frozen: boolean; readonly version: string | undefined },
  manifestOf: (name: string, version: string) => VersionManifest | undefined,
): Lockfile {
  const recorded = withRecipePackages(source).packages;
  const isRecorded = ([path, entry]: [string, LockfileEntry]) =>
    recorded[path]?.riftyShadowRecipe === entry.riftyShadowRecipe && path in recorded;
  // A recipe installs the package without the optional ones npm records.
  const isRecipes = (before: LockfileEntry, entry: LockfileEntry) =>
    before.riftyShadowRecipe !== entry.riftyShadowRecipe ||
    !sameStringRecord(before.optionalDependencies, entry.optionalDependencies);
  if (frozen && Object.entries(installed.packages).every(isRecorded)) return source;

  const packages = { ...source.packages };
  // A lock rifty wrote from scratch marks recipes in `packages`: a mark goes with its trace fact.
  for (const [path, entry] of Object.entries(source.packages))
    if (entry.riftyShadowRecipe && !installed.packages[path]) delete packages[path];
  if (frozen) {
    const own = Object.entries(installed.packages).filter(([path, entry]) => {
      const before = source.packages[path];
      const isRedirect = coveredPaths.has(path) && !entry.riftyShadowRecipe;
      return before === undefined || (path !== '' && !isRedirect && isRecipes(before, entry));
    });
    const rifty = { ...installed.rifty, packages: Object.fromEntries(own) } as Lockfile['rifty'];
    return asWritten({ ...source, packages, rifty });
  }

  const own: Lockfile['packages'] = {};
  const recordedVersion = source.packages['']?.version ?? NO_VERSION;
  const root = { ...NO_EDGES, ...installed.packages[''], version };
  const rootChanged =
    recordedVersion !== (version ?? NO_VERSION) ||
    !lockfileRootMatchesRequest(source, installed.packages['']!);
  if (rootChanged) packages[''] = { ...NPM_HEAD, ...source.packages[''], ...root } as LockfileEntry;
  for (const [path, entry] of Object.entries(installed.packages)) {
    const before = source.packages[path];
    const covered = coveredPaths.get(path) === entry.version;
    // A plain redirect (bcrypt) is planned anew each time; a recipe's trace needs its entry.
    if (path === '' || (covered && !entry.riftyShadowRecipe)) continue;
    const same = before !== undefined && (covered || samePackage(before, entry));
    const packageName = entry.name ?? lockfilePathBareName(path);
    const manifest = manifestOf(packageName, entry.version);
    for (const name of Object.keys(covered ? {} : (entry.dependencies ?? {}))) {
      const nested = `${path}/node_modules/${name}`;
      const hit = pinnedEntryForParent(installed, name, path)?.installPath;
      const bundled = packages[nested]?.inBundle && (same || bundledNames(manifest).includes(name));
      if (hit && hit !== nested && !bundled) delete packages[nested];
    }
    if (same) {
      if (isRecipes(before, entry)) own[path] = entry;
      // What rifty's own entry of a twin lacks once it is npm's package.
      else if (
        !covered &&
        ((entry.bin && !before.bin) || (entry.bundleDependencies && !before.bundleDependencies))
      )
        packages[path] = {
          bin: entry.bin,
          bundleDependencies: entry.bundleDependencies,
          ...before,
        };
      continue;
    }
    if (manifest && entry.riftyShadowRecipe) {
      own[path] = entry;
      packages[path] = withNpmFacts(npmEntry(packageName, manifest), manifest);
      continue;
    }
    // A package that only moved, or was a substitute, keeps what was recorded of it.
    const from = Object.keys(recorded).find(
      (at) => recorded[at]!.resolved && recorded[at]!.resolved === entry.resolved,
    );
    const facts =
      manifest ?? (from === undefined ? undefined : (recorded[from] as Partial<VersionManifest>));
    packages[path] = withNpmFacts(entry, facts);
    for (const name of bundledNames(facts)) {
      const bundled = recorded[`${from}/node_modules/${name}`];
      if (bundled?.inBundle) packages[`${path}/node_modules/${name}`] = bundled;
    }
  }
  const lockfile = { ...source, packages };
  // An old version of an optional package skipped here is no record of the one its upgraded parent
  // names.
  const isStale = (kinds: readonly EdgeKind[], parent: string, range: string, hit: string) =>
    kinds.includes('optional') &&
    packages[parent] !== source.packages[parent] &&
    !Object.hasOwn(installed.packages, hit) &&
    // npm drops what the old version needed, also where the new one has it as an optional peer.
    (kinds.includes('peer') || !matchesRange(packages[hit]!.version, range));
  const reachable = reachableLockfilePaths(lockfile, isStale);
  const changed =
    Object.keys(source.packages).some((path) => !(path in packages)) ||
    [...reachable].some((path) => packages[path] !== source.packages[path]);
  for (const [path, entry] of Object.entries(installed.packages)) {
    if (!(path in packages) || reachable.has(path)) continue;
    // A lock rifty wrote from scratch has it here until the lock changes.
    if (path in source.packages && !changed) continue;
    own[path] = entry;
    delete packages[path];
  }
  // Without a trace when a companion is all rifty added.
  const rifty = (
    Object.keys(own).length > 0 ? { ...installed.rifty, packages: own } : installed.rifty
  ) as Lockfile['rifty'];
  if (!changed) return asWritten({ ...source, packages, rifty });

  const without = (...skipped: EdgeKind[]) =>
    reachableLockfilePaths(lockfile, (kinds) => kinds.some((kind) => skipped.includes(kind)));
  const [notDev, notOptional, notPeer] = [without('dev'), without('optional'), without('peer')];
  const production = without('dev', 'optional');
  for (const [path, entry] of Object.entries(packages)) {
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
  const sorted = Object.entries(packages).sort(([a], [b]) => a.localeCompare(b, 'en'));
  // npm leaves the lock's own version when package.json drops its.
  const written = {
    ...source,
    version: version ?? source.version,
    packages: Object.fromEntries(sorted),
    rifty,
  };
  return asWritten({ ...NPM_HEAD, ...written });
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

/** npm's entry of a package a recipe replaced here. */
function npmEntry(name: string, manifest: VersionManifest): LockfileEntry {
  const { version, dist, optionalDependencies, peerDependencies, cpu, os } = manifest;
  return {
    version,
    resolved: dist.tarball,
    integrity: dist.integrity,
    dependencies: requiredDependencyEdges(manifest.dependencies, optionalDependencies),
    optionalDependencies,
    peerDependencies,
    bin: normalizePackageBin(name, manifest.bin),
    ...(hasInstallScript(manifest.scripts) ? { hasInstallScript: true } : {}),
    cpu,
    os,
  } as LockfileEntry;
}

/** What npm records of a package beside the facts rifty resolves by. */
function withNpmFacts(
  entry: LockfileEntry,
  manifest: Partial<VersionManifest> | undefined,
): LockfileEntry {
  const { license, engines, deprecated, libc, peerDependenciesMeta } = manifest ?? {};
  const funding =
    typeof manifest?.funding === 'string' ? { url: manifest.funding } : manifest?.funding;
  const dependencies = Object.keys(entry.dependencies ?? {}).length
    ? entry.dependencies
    : undefined;
  const facts = { license, engines, deprecated, libc, peerDependenciesMeta, funding };
  const bundled = bundledNames(manifest);
  const bundleDependencies = bundled.length > 0 ? bundled : undefined;
  return { ...entry, ...facts, bundleDependencies, dependencies } as LockfileEntry;
}

/** As npm reads the field: `true` is every dependency, `false` (ethjs-util 0.1.6) is none. */
const bundledNames = (manifest: Partial<VersionManifest> = {}): readonly string[] => {
  const { bundleDependencies, dependencies = {} } = manifest;
  return bundleDependencies === true ? Object.keys(dependencies) : bundleDependencies || [];
};

/** What rifty writes in a new lock for a project without a version. */
const NO_VERSION = '0.0.0';

/** The fields npm writes first. */
const NPM_HEAD = { name: undefined, version: undefined };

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

export interface OptionalEdge {
  readonly depName: string;
  readonly depRange: string;
  readonly parentName: string;
}

/** Optional-dependency warn messages, verbatim across sources. A platform-native
 * optional sibling is EXPECTED to skip (ADR-0051) and is phrased as such so a
 * pack of bindings does not read as a wall of install errors. `EBROKENLOCK
 * missing-entry` (`npm ci`: `EUSAGE`) on an optional edge = npm dropped a failed
 * optional at write time → warn-and-skip (npm parity); other reasons, path
 * conflicts, and tar corruption stay loud. */
export function warnOptional(desc: OptionalEdge, err: unknown): void {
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
