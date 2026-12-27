/** The package.json files a process has asked for, and the nearest one to a file. */
import type { SafeMapLike } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { basename, dirname, joinPath } from '@riftydev/vfs/internal';
import { type PackageJson, parsePackageConfig } from './package-config.ts';

/** Parsed `package.json` by ABSOLUTE path (perf #5). */
export type PkgCache = SafeMapLike<string, PackageJson>;

/**
 * What a read of no package.json fails with; any other failure is the store's own. By the code, not
 * the class: a store of another copy of `@riftydev/vfs` throws that copy's `VfsError`.
 */
function noPackageJson(error: unknown): boolean {
  switch ((error as { readonly code?: unknown } | null | undefined)?.code) {
    case 'ENOENT':
    case 'ENOTDIR':
    case 'ELOOP':
    case 'EISDIR':
    case 'EACCES':
    case 'ENXIO':
      return true;
    default:
      return false;
  }
}

/**
 * `path`'s package.json, kept while it is there (perf #5); `null` where there is none. One read finds
 * either out: a `stat` before it is an exchange more in a child whose store is another realm's. That
 * none was there is not kept, nor that one was (docs/backlog/runtime-js/package-json-kept-as-node.md).
 * A broken one is read again next time, as in Node.
 */
export function readPackageJson(
  vfs: FsSync,
  pkgCache: PkgCache,
  path: string,
  importing?: string,
): PackageJson | null {
  const hit = pkgCache.get(path);
  if (hit !== undefined && vfs.statSyncOrNull(path)?.isFile) return hit;
  let bytes: Uint8Array;
  try {
    bytes = vfs.readFileBytesSync(path);
  } catch (error) {
    if (noPackageJson(error)) return null;
    throw error;
  }
  const parsed = parsePackageConfig(bytes, path, importing);
  pkgCache.set(path, parsed);
  return parsed;
}

/**
 * Nearest manifest up to node_modules; `broken`: what Node throws where it reads this one. A failure
 * of the store itself is thrown: whoever asks, it is no answer.
 */
export function findPackageScope(
  vfs: FsSync,
  pkgCache: PkgCache,
  filePath: string,
): { dir: string; pkg: PackageJson; broken?: unknown } | null {
  let dir = dirname(filePath);
  while (true) {
    if (basename(dir) === 'node_modules') return null;
    const candidate = joinPath(dir, 'package.json');
    try {
      const pkg = readPackageJson(vfs, pkgCache, candidate);
      if (pkg !== null) return { dir, pkg, broken: undefined };
    } catch (broken) {
      if ((broken as { code?: unknown }).code !== 'ERR_INVALID_PACKAGE_CONFIG') throw broken;
      return { dir, pkg: {}, broken };
    }
    if (dir === '/') return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
