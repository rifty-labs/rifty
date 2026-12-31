import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs, VfsDirent } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { PlacedPackage } from './install-packages.ts';
import type { ShadowSubstitutionPlan } from './internal/shadow/planner.ts';
import type { Lockfile, LockfileEntry, PreparedInstallPackage } from './linker.ts';
import { isInTarball } from './lockfile-lookup.ts';
import type { TreeRemover } from './tree-remover.ts';

export const BUNDLED_MANIFEST = /^((?:node_modules\/(?:@[^/]+\/)?[^/.@][^/]*\/)+)package\.json$/;

export interface PackageIdentity {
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
  installing: readonly PreparedInstallPackage<PlacedPackage>[],
  /** Path → the link's text. */
  links: ReadonlyMap<string, string>,
  shadowPlan: ShadowSubstitutionPlan,
  /** Placed anew though name and version are there. */
  anew: ReadonlySet<string>,
  /** The commands of unchanged packages: they outlive a new version of the package around them. */
  commands: readonly string[],
  checkpoint: () => void | Promise<void>,
  { targets, isPlace }: TreeRemover,
  discard: (path: string) => Promise<void>,
): Promise<void> {
  const after = next.packages;
  const { incoming, bundled } = incomingPackages(installing, shadowPlan);
  const tree = new Set([...Object.keys(after), ...incoming.keys()]);
  /** What a new version of the package around it leaves in place: not what comes in its tarball. */
  const kept = new Set([...tree].filter((path) => !bundled.has(path) && !isInTarball(next, path)));
  for (const path of [...commands, ...targets]) kept.add(path);
  /** Every directory with one of them somewhere below it. */
  const above = new Set<string>();
  for (const path of kept)
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1))
      above.add(path.slice(0, end));

  const { listed, list, locate } = treeReader(vfs, cwd);
  const remove = async (path: string) => {
    await checkpoint();
    await discard(path);
    const slash = path.lastIndexOf('/');
    (await listed.get(path.slice(0, Math.max(slash, 0))))?.delete(path.slice(slash + 1));
  };
  /** Empties `dir` but for the packages placed in it on their own. The manifest goes first: cut off
   * after it, what is left passes for no package (`holds`). */
  const clear = async (dir: string): Promise<void> => {
    const isManifest = ({ name }: VfsDirent) => Number(name === 'package.json');
    const entries = [...(await list(dir)).values()];
    for (const { name, isDirectory } of entries.sort((a, b) => isManifest(b) - isManifest(a))) {
      const at = `${dir}/${name}`;
      if (kept.has(at)) continue;
      if (isDirectory && above.has(at)) await clear(at);
      else await remove(at);
    }
  };

  /** It, but not what a link leads to. */
  const take = (path: string) => (above.has(path) ? clear(path) : remove(path));

  if (!(await vfs.exists(cwd))) return;

  // Sorted: a package comes before what is nested in it.
  for (const path of [...new Set([...Object.keys(before), ...tree])].sort()) {
    // An entry outside `node_modules` is a directory of the user's own.
    if (!isPlace(path) || normalizePath(path) !== path) continue;
    if (targets.has(path) && !tree.has(path)) continue;
    await checkpoint();
    const found = await locate(path);
    if (found === undefined) continue;
    const text = links.get(path);
    if (text !== undefined) {
      const isThere =
        found.link && found.at === path && (await vfs.readlink(joinPath(cwd, path))) === text;
      if (!isThere) await remove(found.at);
      continue;
    }
    const goes = incoming.has(path);
    if (found.link) {
      // Below a directory of the user's only a link npm made is not theirs.
      if (!path.startsWith('node_modules/') && !before[path]?.link) continue;
      if (goes || (found.at === path && !tree.has(path))) await remove(found.at);
    } else if (!tree.has(path) || (goes && !found.directory)) {
      await take(path);
    } else if (goes) {
      // One in a tarball stays or goes with the package around it.
      const isOther =
        !bundled.has(path) && !(await holds(vfs, joinPath(cwd, path), incoming.get(path)));
      if (anew.has(path) || isOther) await clear(path);
      const modules = `${path}/node_modules`;
      if (!(await list(path)).get('node_modules')?.isDirectory) continue;
      const isListed = (nested: string) => path.startsWith('node_modules/') || nested in before;
      for (const nested of await packagesIn(modules, list))
        if (!tree.has(nested) && !targets.has(nested) && isListed(nested)) await take(nested);
    }
  }
}

/**
 * A lock without the packages below a directory that are the directory's own: no link leads there any
 * more (the lock may be older than the disk), or the user has it elsewhere, behind a link.
 */
export async function withoutUnlinked(
  vfs: Vfs,
  cwd: string,
  lock: Lockfile | null,
): Promise<Lockfile | null> {
  if (!lock?.packages) return lock;
  const linked: string[] = [];
  for (const [path, { link, resolved }] of Object.entries(lock.packages)) {
    if (!link || !resolved) continue;
    const at = joinPath(cwd, path);
    const text = await vfs.readlink(at).catch(() => null);
    if (text === null || joinPath(at, '..', text) !== joinPath(cwd, resolved)) continue;
    const parts = resolved.split('/');
    const above = parts.map((_, index) => joinPath(cwd, ...parts.slice(0, index + 1)));
    const links = await Promise.all(above.map((dir) => vfs.readlink(dir).catch(() => null)));
    if (links.every((link) => link === null)) linked.push(resolved);
  }
  const packages = Object.fromEntries(
    Object.entries(lock.packages).filter(
      ([path]) =>
        path.startsWith('node_modules/') ||
        !path.includes('node_modules/') ||
        linked.some((dir) => path === dir || path.startsWith(`${dir}/`)),
    ),
  );
  return { ...lock, packages };
}

/** What is on disk below `cwd`, each directory read once. */
export function treeReader(vfs: Vfs, cwd: string) {
  const listed = new Map<string, Promise<Map<string, VfsDirent>>>();
  /** `dir` is a directory that is there. */
  const list = (dir: string) => {
    let entries = listed.get(dir);
    if (entries === undefined) {
      entries = vfs
        .readdir(joinPath(cwd, dir))
        .then((all) => new Map(all.map((entry) => [entry.name, entry])));
      listed.set(dir, entries);
    }
    return entries;
  };
  /** The first link in a `node_modules` on the way to `path`, else `path` itself; undefined when
   * nothing is there. A link above is a directory as the user keeps it. */
  const locate = async (path: string) => {
    let at = '';
    let entry: VfsDirent | undefined;
    for (const name of path.split('/')) {
      if (entry && !entry.isDirectory && !(entry.isSymbolicLink && (await isDirectory(at))))
        return undefined;
      entry = (await list(at)).get(name);
      if (entry === undefined) return undefined;
      at = joinPath(at, name);
      if (entry.isSymbolicLink && /(^|\/)node_modules(\/|$)/.test(at)) break;
    }
    return { at, link: entry?.isSymbolicLink === true, directory: entry?.isDirectory === true };
  };
  const isDirectory = (path: string) =>
    vfs.stat(joinPath(cwd, path)).then(
      (stat) => stat.isDirectory,
      () => false,
    );
  return { listed, list, locate };
}

/**
 * A link in the `node_modules` of a directory of the user's is of theirs, or of another installer:
 * nothing goes past it or in its place. Asked before anything is written.
 */
export async function assertNoLinkBelow(
  vfs: Vfs,
  cwd: string,
  paths: readonly string[],
  /** Paths of links npm made or makes, with the text where it is known. */
  made: ReadonlyMap<string, string | undefined>,
): Promise<void> {
  const { locate } = treeReader(vfs, cwd);
  for (const path of paths) {
    if (path.startsWith('node_modules/')) continue;
    const found = await locate(path);
    if (!found?.link) continue;
    if (found.at === path && made.has(path)) {
      const text = made.get(path);
      if (text === undefined || (await vfs.readlink(joinPath(cwd, path))) === text) continue;
    }
    const modules = path.slice(0, `${path}/`.indexOf('node_modules/') + 'node_modules'.length);
    throw new NotImplementedError(
      'npm-client.linked-directory',
      `${found.at} is a link, and ${path} goes there; take ${modules} away and install again`,
    );
  }
}

/**
 * What to write of a package below a linked directory, or of one without npm's record of the tree.
 * The same one that is there is the user's to edit, as npm leaves it, a link inside it too: only what
 * it lacks, for an install that was cut off. That one may have left a file without its mode.
 */
export async function lacking<T extends PlacedPackage>(
  vfs: Vfs,
  cwd: string,
  { relativePath, package: pkg }: PreparedInstallPackage<T>,
  { locate }: Pick<ReturnType<typeof treeReader>, 'locate'> = treeReader(vfs, cwd),
): Promise<Pick<PlacedPackage, 'files' | 'modes'>> {
  const manifest = pkg.files['package.json'];
  const wanted = manifest && identity(new TextDecoder().decode(manifest));
  if (!(await holds(vfs, joinPath(cwd, relativePath), wanted))) return pkg;
  if ((await locate(relativePath))?.link) return pkg;
  /** Links in the place of a bundled package: `removeReplacedPackages` takes them. */
  const going = new Set<string>();
  for (const file of Object.keys(pkg.files)) {
    const bundled = BUNDLED_MANIFEST.exec(file)?.[1];
    if (bundled === undefined) continue;
    const found = await locate(`${relativePath}/${bundled}`.slice(0, -1));
    if (found?.link) going.add(found.at);
  }
  const files: Record<string, Uint8Array> = {};
  const modes: Record<string, number> = {};
  for (const [file, bytes] of Object.entries(pkg.files)) {
    const found = await locate(`${relativePath}/${file}`);
    const isGone = found === undefined || going.has(found.at);
    if (isGone) files[file] = bytes;
    const mode = pkg.modes?.[file];
    if (mode !== undefined && (isGone || !found.link)) modes[file] = mode;
  }
  return { files, modes };
}

/** Whether `dir` is a copy of the package `files` make up, by name and version. */
export async function holds(
  vfs: Vfs,
  dir: string,
  wanted: PackageIdentity | undefined,
): Promise<boolean> {
  if (wanted === undefined) return false;
  const there = await packageIn(vfs, dir);
  return there?.name === wanted.name && there?.version === wanted.version;
}

export async function packageIn(vfs: Vfs, dir: string): Promise<PackageIdentity | undefined> {
  const at = joinPath(dir, 'package.json');
  return (await vfs.exists(at)) ? identity(await vfs.readFileText(at)) : undefined;
}

/** Every package directory the install writes: placed ones, those in their tarballs, substitutes.
 * Undefined: its manifest names no package. */
function incomingPackages(
  installing: readonly PreparedInstallPackage<PlacedPackage>[],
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
    if (!incoming.has(relativePath))
      incoming.set(
        relativePath,
        pkg.isInstalled ? { name: pkg.registryName ?? pkg.name, version: pkg.version } : undefined,
      );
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

export function identity(manifest: string): PackageIdentity | undefined {
  try {
    return JSON.parse(manifest) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The names of all packages in `node_modules`, nested ones too; not what is behind a link. */
export async function installedNames(vfs: Vfs, cwd: string): Promise<ReadonlySet<string>> {
  const names = new Set<string>();
  const list = async (dir: string) =>
    new Map((await vfs.readdir(joinPath(cwd, dir))).map((entry) => [entry.name, entry]));
  const search = async (modules: string): Promise<void> => {
    for (const path of await packagesIn(modules, list)) {
      names.add(path.slice(modules.length + 1));
      const slash = path.lastIndexOf('/');
      const entry = (await list(path.slice(0, slash))).get(path.slice(slash + 1));
      if (!entry?.isDirectory || entry.isSymbolicLink) continue;
      if ((await list(path)).get('node_modules')?.isDirectory) await search(`${path}/node_modules`);
    }
  };
  if (await vfs.exists(joinPath(cwd, 'node_modules'))) await search('node_modules');
  return names;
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
