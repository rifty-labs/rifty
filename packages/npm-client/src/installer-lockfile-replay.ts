import { pinnedEntryForParent } from './installer-lockfile-reader.ts';
import type { ShadowSubstitutionPlan } from './internal/shadow/planner.ts';
import type { Lockfile, RootLockfileDependencyMaps } from './linker.ts';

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

export interface ReplayPin {
  readonly origin: 'lockfile' | 'metadata';
  readonly installPath?: string;
}

export interface LockfileReplayAccounting {
  readonly reachedLockfilePaths: Set<string>;
  readonly skippedLockfilePaths: Set<string>;
}

export function createLockfileReplayAccounting(): LockfileReplayAccounting {
  return { reachedLockfilePaths: new Set(), skippedLockfilePaths: new Set() };
}

export function recordReplayReached(accounting: LockfileReplayAccounting, pin: ReplayPin): void {
  if (pin.origin !== 'lockfile' || pin.installPath === undefined) return;
  accounting.reachedLockfilePaths.add(pin.installPath);
  accounting.skippedLockfilePaths.delete(pin.installPath);
}

export function recordReplaySkippedPin(accounting: LockfileReplayAccounting, pin: ReplayPin): void {
  if (pin.origin === 'lockfile' && pin.installPath !== undefined) {
    accounting.skippedLockfilePaths.add(pin.installPath);
  }
}

export function recordReplaySkippedError(
  accounting: LockfileReplayAccounting,
  error: unknown,
): void {
  const installPath = (error as { installPath?: unknown })?.installPath;
  if (typeof installPath === 'string') accounting.skippedLockfilePaths.add(installPath);
}

/** A skipped optional's subtree is never walked, but its entries stay
 * lock-recorded (npm keeps them; sharp: `@img/sharp-<platform>` →
 * `@img/sharp-libvips-<platform>`). They are reachable through the skipped
 * boundary, so they are recorded skips for the coverage gate and the lock
 * rewrite — never unreached orphans. Same walk-up lookup as `resolve`/
 * `hasLockEntry` (`pinnedEntryForParent`) — no second copy. */
export function expandReplaySkipClosure(
  lockfile: Lockfile,
  accounting: LockfileReplayAccounting,
): void {
  const { reachedLockfilePaths, skippedLockfilePaths } = accounting;
  const queue = [...skippedLockfilePaths];
  while (queue.length > 0) {
    const parentPath = queue.pop();
    if (parentPath === undefined) break;
    const entry = lockfile.packages[parentPath];
    if (entry === undefined) continue;
    const edges = {
      ...entry.dependencies,
      ...entry.optionalDependencies,
      ...entry.peerDependencies,
    };
    for (const name of Object.keys(edges)) {
      const hit = pinnedEntryForParent(lockfile, name, parentPath);
      if (hit === undefined) continue;
      if (reachedLockfilePaths.has(hit.installPath)) continue;
      if (skippedLockfilePaths.has(hit.installPath)) continue;
      skippedLockfilePaths.add(hit.installPath);
      queue.push(hit.installPath);
    }
  }
}

export function assertLockfileReplayCoverage(
  lockfile: Lockfile,
  reachedLockfilePaths: ReadonlySet<string>,
  skippedLockfilePaths: ReadonlySet<string>,
  shadowPlan: ShadowSubstitutionPlan,
): void {
  const shadowMaterializationPaths = new Set(
    shadowPlan.substitutions.map((substitution) => substitution.materialization.installPath),
  );
  const unreachedEntries = Object.entries(lockfile.packages)
    .filter(
      ([installPath, entry]) =>
        installPath !== '' &&
        entry.inBundle !== true &&
        !shadowMaterializationPaths.has(installPath) &&
        !reachedLockfilePaths.has(installPath) &&
        !skippedLockfilePaths.has(installPath),
    )
    .map(([installPath]) => installPath);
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

export function lockfileRootMatchesRequest(
  lockfile: Lockfile,
  request: RootLockfileDependencyMaps,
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
  expected: Readonly<Record<string, string>>,
): boolean {
  const actualEntries = Object.entries(actual ?? {}).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const expectedEntries = Object.entries(expected).sort(([left], [right]) =>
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

/** Real `npm ci` refuses a lock without them. An entry keeps its place; where this install put another
 * version there, it goes under the package that needs it, as in npm's tree. */
export function preserveSkippedLockfileEntries(
  lockfile: Lockfile,
  source: Lockfile,
  skippedLockfilePaths: ReadonlySet<string>,
): void {
  const { packages } = lockfile;
  const place = (from: string, to: string): void => {
    const entry = source.packages[from];
    if (entry === undefined || Object.hasOwn(packages, to)) return;
    packages[to] = { ...entry };
    const { dependencies, optionalDependencies, peerDependencies } = entry;
    for (const name of Object.keys({
      ...dependencies,
      ...optionalDependencies,
      ...peerDependencies,
    })) {
      const hit = pinnedEntryForParent(source, name, from);
      if (hit === undefined) continue;
      const kept = hit.installPath.startsWith(`${from}/`)
        ? `${to}${hit.installPath.slice(from.length)}`
        : hit.installPath;
      const isTaken = (packages[kept] ?? hit.entry).version !== hit.entry.version;
      place(hit.installPath, isTaken ? `${to}/node_modules/${name}` : kept);
    }
  };
  // An owner sorts before what is nested in it; without its owner no edge would reach an entry.
  for (const path of [...skippedLockfilePaths].sort()) {
    const owner = path.slice(0, Math.max(0, path.lastIndexOf('/node_modules/')));
    if (Object.hasOwn(packages, owner)) place(path, path);
  }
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
 * missing-entry` on an optional edge = npm dropped a failed optional at write
 * time → warn-and-skip (npm parity); other EBROKENLOCK reasons, path conflicts,
 * and tar corruption stay loud. */
export function warnOptional(desc: OptionalEdge, err: unknown): void {
  const code = (err as { code?: unknown })?.code;
  const reason = (err as { reason?: unknown })?.reason;
  if (
    (code === 'EBROKENLOCK' && reason !== 'missing-entry') ||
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
