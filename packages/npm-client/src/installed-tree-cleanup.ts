import type { Vfs, VfsDirent } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { Lockfile, PreparedInstallPackage } from './linker.ts';

const PACKAGE_PATH = /^node_modules\/(?!\.)/;

/**
 * Clears what the new tree replaces, before it is linked: a package the old lock names and the new
 * one does not, a directory holding another package or version than the one going there, and inside
 * an installed package every copy the new lock lacks (Node would find it first). Disk decides, so a
 * deleted or foreign lock and an interrupted install leave nothing behind. npm also removes top-level
 * entries no lock names; those may be the user's, so they stay. A link goes, its target never.
 */
export async function removeReplacedPackages(
  vfs: Vfs,
  cwd: string,
  prior: Lockfile | null,
  next: Lockfile,
  installing: readonly PreparedInstallPackage[],
  checkpoint: () => void,
): Promise<void> {
  const before = prior?.packages ?? {};
  const after = next.packages;
  const incoming = new Map(installing.map((entry) => [entry.relativePath, entry.package.files]));
  const listed = new Map<string, Map<string, VfsDirent>>();
  const list = async (dir: string) => {
    let entries = listed.get(dir);
    if (entries === undefined) {
      const at = joinPath(cwd, dir);
      const found = (await vfs.exists(at)) ? await vfs.readdir(at) : [];
      entries = new Map(found.map((entry) => [entry.name, entry]));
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
      if (entry.isSymbolicLink) return { at, link: true };
    }
    return { at, link: false };
  };
  const remove = async (path: string) => {
    checkpoint();
    await vfs.rm(joinPath(cwd, path), { recursive: true, force: true });
    const slash = path.lastIndexOf('/');
    listed.get(path.slice(0, Math.max(slash, 0)))?.delete(path.slice(slash + 1));
  };

  // Sorted: a package comes before what is nested in it.
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)].sort())) {
    // An entry outside `node_modules`, and the link to it, is a directory of the user's own.
    if (!PACKAGE_PATH.test(path) || normalizePath(path) !== path) continue;
    if ((after[path] ?? before[path])?.link) continue;
    checkpoint();
    const found = await locate(path);
    if (found === undefined) continue;
    const files = incoming.get(path);
    if (found.link) {
      if (files || (found.at === path && !after[path])) await remove(found.at);
    } else if (!after[path] || (files && !(await holds(vfs, joinPath(cwd, path), files)))) {
      await remove(path);
    } else if (files) {
      const modules = `${path}/node_modules`;
      if ((await locate(modules))?.link !== false) continue;
      for (const nested of await packagesIn(modules, list))
        if (!after[nested]) await remove(nested);
    }
  }
}

/** Whether `dir` is a copy of the package `files` make up, by name and version. */
async function holds(
  vfs: Vfs,
  dir: string,
  files: Readonly<Record<string, Uint8Array>>,
): Promise<boolean> {
  const manifest = files['package.json'];
  const at = joinPath(dir, 'package.json');
  if (manifest === undefined || !(await vfs.exists(at))) return false;
  try {
    const there = JSON.parse(await vfs.readFileText(at));
    const incoming = JSON.parse(new TextDecoder().decode(manifest));
    return there.name === incoming.name && there.version === incoming.version;
  } catch {
    return false;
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
    if (name.startsWith('@') && isDirectory && !isSymbolicLink)
      for (const scoped of (await list(at)).keys()) found.push(`${at}/${scoped}`);
    else found.push(at);
  }
  return found;
}
