import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs, VfsDirent } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { ShadowSubstitutionPlan } from './internal/shadow/planner.ts';
import type { Lockfile, LockfileEntry, PreparedInstallPackage } from './linker.ts';

const PACKAGE_PATH = /^node_modules\/(?!\.)/;
const BUNDLED_MANIFEST = /^((?:node_modules\/(?:@[^/]+\/)?[^/.@][^/]*\/)+)package\.json$/;

interface PackageIdentity {
  readonly name?: unknown;
  readonly version?: unknown;
}

/**
 * What has to leave the disk, in order, before the new tree is linked: a package the old lock names and the new
 * one does not, a directory holding another package or version than the one going there, and inside
 * an installed package every copy the new tree lacks (Node would find it first). Disk decides, so a
 * deleted or foreign lock and an interrupted install leave nothing behind. npm also removes top-level
 * entries no lock names; those may be the user's, so they stay. A link goes, its target never.
 */
export async function planRemovals(
  vfs: Vfs,
  cwd: string,
  before: Readonly<Record<string, Partial<LockfileEntry>>>,
  next: Lockfile,
  installing: readonly PreparedInstallPackage[],
  shadowPlan: ShadowSubstitutionPlan,
): Promise<string[]> {
  const removals: string[] = [];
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

  const list = memoizedList(vfs, cwd);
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
    removals.push(path);
    const slash = path.lastIndexOf('/');
    (await list(path.slice(0, Math.max(slash, 0)))).delete(path.slice(slash + 1));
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

  if (!(await vfs.exists(cwd))) return removals;

  // Sorted: a package comes before what is nested in it.
  for (const path of [...new Set([...Object.keys(before), ...tree])].sort()) {
    // An entry outside `node_modules`, and the link to it, is a directory of the user's own.
    if (!PACKAGE_PATH.test(path) || normalizePath(path) !== path) continue;
    if ((after[path] ?? before[path])?.link) continue;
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
  return removals;
}

export interface InstalledPackage {
  readonly path: string;
  readonly name: string;
  readonly version: string;
  readonly needs: readonly string[];
}

/** Every package in `node_modules`, nested ones too; not what is behind a link. */
export async function installedPackages(vfs: Vfs, cwd: string): Promise<InstalledPackage[]> {
  const found: InstalledPackage[] = [];
  const list = memoizedList(vfs, cwd);
  const search = async (parent: string): Promise<void> => {
    if (!(await list(parent)).get('node_modules')?.isDirectory) return;
    const modules = joinPath(parent, 'node_modules');
    for (const path of await packagesIn(modules, list)) {
      const text = joinPath(cwd, path, 'package.json');
      if (!(await vfs.exists(text))) continue;
      const manifest = identity(await vfs.readFileText(text)) as Partial<LockfileEntry> | undefined;
      found.push({
        path,
        name: path.slice(modules.length + 1),
        version: String(manifest?.version),
        needs: Object.keys({
          ...manifest?.dependencies,
          ...manifest?.optionalDependencies,
          ...manifest?.peerDependencies,
        }),
      });
      const slash = path.lastIndexOf('/');
      const entry = (await list(path.slice(0, slash))).get(path.slice(slash + 1));
      if (!entry?.isSymbolicLink) await search(path);
    }
  };
  if (await vfs.exists(cwd)) await search('');
  return found;
}

/**
 * Refuses, before anything is written, an install that did not get an optional package and whose
 * `removals` would take an installed copy of it off the disk, or of what that copy needs: the install
 * never came to those. npm leaves them alone: it fetches nothing for what is installed.
 */
export async function assertMissedPackagesStay(
  vfs: Vfs,
  cwd: string,
  missed: ReadonlyMap<string, unknown>,
  removals: readonly string[],
): Promise<void> {
  const notFetched = [...missed].filter(([, error]) => isNotFetched(error));
  if (notFetched.length === 0 || removals.length === 0) return;
  const installed = await installedPackages(vfs, cwd);
  const isLost = ({ path }: InstalledPackage) =>
    removals.some((gone) => `${path}/package.json` === gone || `${path}/`.startsWith(`${gone}/`));
  for (const [name, error] of notFetched) {
    for (const copy of installed.filter((candidate) => candidate.name === name)) {
      const needs = new Set(copy.needs);
      for (const needed of needs)
        for (const each of installed)
          if (each.name === needed) for (const need of each.needs) needs.add(need);
      const lost = isLost(copy)
        ? copy
        : installed.find((each) => each.name !== name && needs.has(each.name) && isLost(each));
      if (lost === undefined) continue;
      const reason = error instanceof Error ? error.message : String(error);
      const what = `${lost.name}@${lost.version}`;
      throw Object.assign(
        new Error(
          `optional package ${name} could not be fetched (${reason}), and ${lost.name === name ? `its installed copy ${what}` : `${what}, which its installed copy needs,`} would be lost. Nothing was changed. Try again when it can be fetched, or delete ${copy.path} to go on without it.`,
        ),
        { code: 'EINSTALLEDNOTFETCHED' as const, packageName: name, path: copy.path },
      );
    }
  }
}

/** Not: rifty refuses the package itself (native, install script). */
function isNotFetched(error: unknown): boolean {
  if (error instanceof NotImplementedError)
    return /^npm-client\.(registry|dependency-spec)\./.test(error.feature);
  return (Object(error) as { code?: unknown }).code !== 'ENATIVEUNSUPPORTED';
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

/** The entries of a directory that is there, read once. */
function memoizedList(vfs: Vfs, cwd: string) {
  const listed = new Map<string, Map<string, VfsDirent>>();
  return async (dir: string): Promise<Map<string, VfsDirent>> => {
    let entries = listed.get(dir);
    if (entries === undefined) {
      entries = new Map(
        (await vfs.readdir(joinPath(cwd, dir))).map((entry) => [entry.name, entry]),
      );
      listed.set(dir, entries);
    }
    return entries;
  };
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
