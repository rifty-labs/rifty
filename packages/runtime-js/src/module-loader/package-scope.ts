import { primordials } from '@riftydev/io';
import { dirname, joinPath, normalizePath } from '@riftydev/vfs/internal';
import { getProcessCwd } from '../builtins/process.ts';
import { type PackageJson, parsePackageConfig } from './package-config.ts';
import type { ModuleRoute } from './resolved-module-read.ts';
import type { ModuleTree } from './stat-cache.ts';

const { SafeMap, StringPrototypeLastIndexOf, StringPrototypeSlice } = primordials;

export const createPkgCache = () => ({
  /** By path as spelled: parsed once (perf #5), good while the file is there. */
  parsed: new SafeMap<string, PackageJson>(),
  /** What Node's `GetPackageJSON` holds by it: the first it found, `null` for none. */
  held: new SafeMap<string, PackageJson | null>(),
});
export type PkgCache = ReturnType<typeof createPkgCache>;

const placeOf = (path: string): string =>
  path[0] === '/' ? normalizePath(path) : joinPath(getProcessCwd(), path);

/** What Node reads it for; `package`: a directory a request names. Without one the look is rifty's own. */
export type PackageReader = ModuleRoute | 'package';

/**
 * The package.json at `path`, `null` for none. The first Node read of a path holds, whatever becomes of
 * the file; that there was none only a `require` or the main holds. A broken one throws each time.
 */
export function readPackageJson(
  vfs: ModuleTree,
  { parsed, held }: PkgCache,
  path: string,
  reader?: PackageReader,
  importing?: string,
): PackageJson | null {
  const first = held.get(path);
  if (first !== undefined) return first;
  const file = placeOf(path);
  let pkg: PackageJson | null = null;
  if (vfs.statSyncOrNull(file)?.isFile) {
    pkg = parsed.get(path) ?? parsePackageConfig(vfs.readFileBytesSync(file), file, importing);
    parsed.set(path, pkg);
  }
  if (reader !== undefined && (pkg !== null || reader === 'require' || reader === 'main'))
    held.set(path, pkg);
  return pkg;
}

/** Node's `parent_path`. */
function parentOf(path: string): string {
  let end = StringPrototypeLastIndexOf(path, '/');
  while (end > 0 && path[end - 1] === '/') end--;
  return end > 0 ? StringPrototypeSlice(path, 0, end) : path[0] === '/' ? '/' : '';
}

/** Nearest manifest up to node_modules, by `filePath` as spelled; `broken`: what Node throws where it reads this one. */
export function findPackageScope(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  filePath: string,
  reader?: PackageReader,
): { dir: string; pkg: PackageJson; broken?: unknown } | null {
  for (let dir = parentOf(filePath); dir !== ''; dir = parentOf(dir)) {
    if (StringPrototypeSlice(dir, -13) === '/node_modules') return null;
    const path = dir === '/' ? '/package.json' : `${dir}/package.json`;
    try {
      const pkg = readPackageJson(vfs, pkgCache, path, reader);
      if (pkg !== null) return { dir: dirname(placeOf(path)), pkg, broken: undefined };
    } catch (broken) {
      return { dir: dirname(placeOf(path)), pkg: {}, broken };
    }
    if (dir === '/') return null;
  }
  return null;
}

/** The package of directory `dir`, as Node's `GetPackageScopeConfig` finds it: by URL, so normalized. */
export const packageAt = (
  vfs: ModuleTree,
  pkgCache: PkgCache,
  dir: string,
  reader: PackageReader,
): ReturnType<typeof findPackageScope> =>
  findPackageScope(vfs, pkgCache, joinPath(dir, 'package.json'), reader);
