import { primordials } from '@riftydev/io';
import { basename, dirname, joinPath } from '@riftydev/vfs/internal';
import { type PackageJson, parsePackageConfig } from './package-config.ts';
import type { ModuleTree } from './stat-cache.ts';

const { SafeMap } = primordials;

/** By absolute path of a package.json. */
export const createPkgCache = () => ({
  /** Parsed once (perf #5), good while the file is there. */
  parsed: new SafeMap<string, PackageJson>(),
  /** Whether a module's `require` found none there, first on the way to its own package. Kept as Node keeps it. */
  absent: new SafeMap<string, boolean>(),
});
export type PkgCache = ReturnType<typeof createPkgCache>;

/** `path`'s package.json, kept once read (perf #5); a broken one is read again next time, as in Node. */
export function readPackageJson(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  path: string,
  importing?: string,
): PackageJson {
  const hit = pkgCache.parsed.get(path);
  if (hit !== undefined) return hit;
  const parsed = parsePackageConfig(vfs.readFileBytesSync(path), path, importing);
  pkgCache.parsed.set(path, parsed);
  return parsed;
}

/** Nearest manifest up to node_modules; `broken`: what Node throws where it reads this one. `keep`: see `absent`. */
export function findPackageScope(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  filePath: string,
  keep = false,
): { dir: string; pkg: PackageJson; broken?: unknown } | null {
  let dir = dirname(filePath);
  while (true) {
    if (basename(dir) === 'node_modules') return null;
    const candidate = joinPath(dir, 'package.json');
    const known = pkgCache.absent.get(candidate);
    if (known !== true) {
      if (vfs.statSyncOrNull(candidate)?.isFile) {
        try {
          const pkg = readPackageJson(vfs, pkgCache, candidate);
          if (keep) pkgCache.absent.set(candidate, false);
          return { dir, pkg, broken: undefined };
        } catch (broken) {
          return { dir, pkg: {}, broken };
        }
      }
      if (keep && known === undefined) pkgCache.absent.set(candidate, true);
    }
    if (dir === '/') return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
