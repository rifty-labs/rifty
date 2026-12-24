import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs, VfsDirent } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { MissedOptionalPackage, PinnedPackage } from './installer-walk.ts';
import type { InstallOptions } from './installer.ts';
import type { ShadowSubstitutionPlan } from './internal/shadow/planner.ts';
import type { Lockfile, LockfileEntry, PreparedInstallPackage } from './linker.ts';
import { resolveEffectivePackageRequest } from './overrides.ts';
import { isLooseSemverRange, matchesRange } from './semver.ts';

const PACKAGE_PATH = /^node_modules\/(?!\.)/;
const BUNDLED_MANIFEST = /^((?:node_modules\/(?:@[^/]+\/)?[^/.@][^/]*\/)+)package\.json$/;

interface PackageIdentity {
  readonly name?: unknown;
  readonly version?: unknown;
}

/**
 * Clears what the new tree replaces, before it is linked: a package the old lock names and the new
 * one does not, a directory holding another package or version than the one going there, and inside
 * an installed package every copy the new tree lacks (Node would find it first). Disk decides, so a
 * deleted or foreign lock and an interrupted install leave nothing behind. npm also removes top-level
 * entries no lock names; those may be the user's, so they stay. A link goes, its target never.
 */
export async function removeReplacedPackages(
  vfs: Vfs,
  cwd: string,
  before: Readonly<Record<string, Partial<LockfileEntry>>>,
  next: Lockfile,
  installing: readonly PreparedInstallPackage[],
  shadowPlan: ShadowSubstitutionPlan,
  checkpoint: () => void,
): Promise<void> {
  const after = next.packages;
  const { incoming, bundled } = incomingPackages(installing, shadowPlan);
  const tree = new Set([...Object.keys(after), ...incoming.keys()]);
  /** What a new version of the package around it leaves in place: not what comes in its tarball. */
  const kept = new Set([...tree].filter((path) => !bundled.has(path) && !after[path]?.inBundle));
  /** Every directory with one of them somewhere below it. */
  const above = new Set<string>();
  for (const path of kept)
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1))
      above.add(path.slice(0, end));

  const listed = new Map<string, Map<string, VfsDirent>>();
  /** `dir` is a directory that is there. */
  const list = async (dir: string) => {
    let entries = listed.get(dir);
    if (entries === undefined) {
      entries = new Map(
        (await vfs.readdir(joinPath(cwd, dir))).map((entry) => [entry.name, entry]),
      );
      listed.set(dir, entries);
    }
    return entries;
  };
  /** The first link on the way to `path`, else `path` itself; undefined when nothing is there. */
  const locate = async (path: string) => {
    let at = '';
    let entry: VfsDirent | undefined;
    for (const name of path.split('/')) {
      if (entry && !entry.isDirectory) return undefined;
      entry = (await list(at)).get(name);
      if (entry === undefined) return undefined;
      at = joinPath(at, name);
      if (entry.isSymbolicLink) break;
    }
    return { at, link: entry?.isSymbolicLink === true, directory: entry?.isDirectory === true };
  };
  const remove = async (path: string) => {
    checkpoint();
    await vfs.rm(joinPath(cwd, path), { recursive: true, force: true });
    const slash = path.lastIndexOf('/');
    listed.get(path.slice(0, Math.max(slash, 0)))?.delete(path.slice(slash + 1));
  };
  /** Empties `dir` but for the packages placed in it on their own. */
  const clear = async (dir: string): Promise<void> => {
    for (const { name, isDirectory } of [...(await list(dir)).values()]) {
      const at = `${dir}/${name}`;
      if (kept.has(at)) continue;
      if (isDirectory && above.has(at)) await clear(at);
      else await remove(at);
    }
  };
  /** Whether the package directory `path` has the package going there, by name and version. */
  const holds = async (path: string) => {
    const goes = incoming.get(path);
    if (goes === undefined || !(await list(path)).has('package.json')) return false;
    const there = identity(await vfs.readFileText(joinPath(cwd, `${path}/package.json`)));
    return there?.name === goes.name && there?.version === goes.version;
  };

  if (!(await vfs.exists(cwd))) return;

  // Sorted: a package comes before what is nested in it.
  for (const path of [...new Set([...Object.keys(before), ...tree])].sort()) {
    // An entry outside `node_modules`, and the link to it, is a directory of the user's own.
    if (!PACKAGE_PATH.test(path) || normalizePath(path) !== path) continue;
    if ((after[path] ?? before[path])?.link) continue;
    checkpoint();
    const found = await locate(path);
    if (found === undefined) continue;
    const goes = incoming.has(path);
    if (found.link) {
      if (goes || (found.at === path && !tree.has(path))) await remove(found.at);
    } else if (!tree.has(path) || (goes && !found.directory)) {
      await remove(path);
    } else if (goes) {
      if (!(await holds(path))) await clear(path);
      const modules = `${path}/node_modules`;
      if (!(await list(path)).get('node_modules')?.isDirectory) continue;
      for (const nested of await packagesIn(modules, list))
        if (!tree.has(nested)) await remove(nested);
    }
  }
}

/** The package Node finds as `name` from the package at `parentPath`. */
export async function findInstalledPackage(
  vfs: Vfs,
  cwd: string,
  parentPath: string,
  name: string,
): Promise<{ readonly path: string; readonly name: unknown; readonly version: string } | null> {
  for (let scope = parentPath; ; ) {
    const path = `${scope === '' ? '' : `${scope}/`}node_modules/${name}`;
    const manifest = joinPath(cwd, `${path}/package.json`);
    if (await vfs.exists(manifest)) {
      const found = identity(await vfs.readFileText(manifest));
      return typeof found?.version === 'string'
        ? { path, name: found.name, version: found.version }
        : null;
    }
    if (scope === '') return null;
    scope = scope.slice(0, Math.max(scope.lastIndexOf('/node_modules/'), 0));
  }
}

/**
 * Refuses, before anything is written, an install that would take an installed optional package off
 * the disk only because the registry did not give it. npm leaves it alone: it fetches nothing for
 * what is installed. A package that is not there, or cannot run here, is skipped as ever.
 */
export async function assertInstalledOptionalsFetched(
  { vfs, cwd, overrides, runtimeTier }: InstallOptions,
  missed: readonly MissedOptionalPackage[],
  next: ReadonlyMap<string, PinnedPackage>,
): Promise<void> {
  for (const { name, range, parentName, parentPath, pin, error } of missed) {
    if (!isNotFetched(error)) continue;
    const request = resolveEffectivePackageRequest(name, range, parentName, overrides, runtimeTier);
    const wanted = pin
      ? { at: pin.name, name: pin.registryName ?? pin.name, range: pin.version }
      : {
          at: request.installName ?? request.effectiveName,
          name: request.effectiveName,
          range: request.effectiveRange,
        };
    const found = await findInstalledPackage(vfs, cwd, parentPath, wanted.at);
    if (found === null || found.name !== wanted.name) continue;
    const { path, version } = found;
    const isTag = wanted.range !== null && !isLooseSemverRange(wanted.range);
    if (!isTag && !matchesRange(version, wanted.range)) continue;
    const goes = next.get(path);
    if (goes?.version === version && (goes.registryName ?? goes.name) === found.name) continue;
    const reason = error instanceof Error ? error.message : String(error);
    throw Object.assign(
      new Error(
        `optional package ${wanted.at}@${version} is installed and could not be fetched (${reason}). Nothing was changed. Try again when the registry answers, or delete ${path} to go on without it.`,
      ),
      { code: 'EINSTALLEDNOTFETCHED' as const, packageName: wanted.at, path },
    );
  }
}

/** Not: the lock leaves it out, or rifty refuses the package itself (native, install script). */
function isNotFetched(error: unknown): boolean {
  if (error instanceof NotImplementedError)
    return /^npm-client\.(registry|dependency-spec)\./.test(error.feature);
  const { code } = Object(error) as { code?: unknown };
  return code !== 'ENATIVEUNSUPPORTED' && code !== 'EBROKENLOCK';
}

/** Every package directory the install writes: placed ones, those in their tarballs, substitutes.
 * Undefined: its manifest names no package. */
function incomingPackages(
  installing: readonly PreparedInstallPackage[],
  shadowPlan: ShadowSubstitutionPlan,
): {
  readonly incoming: ReadonlyMap<string, PackageIdentity | undefined>;
  readonly bundled: ReadonlySet<string>;
} {
  const incoming = new Map<string, PackageIdentity | undefined>();
  const bundled = new Set<string>();
  for (const { materialization } of shadowPlan.substitutions)
    incoming.set(materialization.installPath, materialization);
  for (const { relativePath, package: pkg } of installing) {
    if (!incoming.has(relativePath)) incoming.set(relativePath, undefined);
    for (const [file, bytes] of Object.entries(pkg.files)) {
      const nested = file === 'package.json' ? '' : BUNDLED_MANIFEST.exec(file)?.[1];
      if (nested === undefined) continue;
      const path = `${relativePath}/${nested}`.replace(/\/$/, '');
      incoming.set(path, identity(new TextDecoder().decode(bytes)));
      if (nested !== '') bundled.add(path);
    }
  }
  return { incoming, bundled };
}

function identity(manifest: string): PackageIdentity | undefined {
  try {
    return JSON.parse(manifest) ?? undefined;
  } catch {
    return undefined;
  }
}

async function packagesIn(
  modules: string,
  list: (dir: string) => Promise<ReadonlyMap<string, VfsDirent>>,
): Promise<string[]> {
  const found: string[] = [];
  for (const { name, isDirectory, isSymbolicLink } of (await list(modules)).values()) {
    if (name.startsWith('.')) continue;
    const at = `${modules}/${name}`;
    if (name.startsWith('@') && isDirectory && !isSymbolicLink) {
      for (const scoped of (await list(at)).keys())
        if (!scoped.startsWith('.')) found.push(`${at}/${scoped}`);
    } else found.push(at);
  }
  return found;
}
