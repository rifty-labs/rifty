/** The package.json files a process has asked for, and the nearest one to a file. */
import { type SafeMapLike, primordials } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { basename, dirname, joinPath } from '@riftydev/vfs/internal';
import { type PackageJson, parsePackageConfig } from './package-config.ts';

const { SafeMap } = primordials;

/** Parsed `package.json` by ABSOLUTE path; `null`: none was there, kept as long (Node). */
export type PkgCache = Pick<SafeMapLike<string, PackageJson | null>, 'get' | 'set'>;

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
 * `path`'s package.json, `null` where there is none: either is kept once asked (perf #5), one
 * exchange in a child whose store is another realm's. A broken one is read again next time, as in Node.
 */
export function readPackageJson(
  vfs: FsSync,
  pkgCache: PkgCache,
  path: string,
  importing?: string,
): PackageJson | null {
  const hit = pkgCache.get(path);
  if (hit !== undefined) return hit;
  let bytes: Uint8Array | null = null;
  try {
    bytes = vfs.readFileBytesSync(path);
  } catch (error) {
    if (!noPackageJson(error)) throw error;
  }
  const read = bytes === null ? null : parsePackageConfig(bytes, path, importing);
  pkgCache.set(path, read);
  return read;
}

/**
 * What a process remembers of its package.json files. Node keeps what it asked for, an absence too, so
 * `node` is written where Node itself asks and nowhere else. `own`: rifty's other questions (twins,
 * `packageRoot`, a directory `import` probes); it keeps no absence.
 */
export interface PackageMemory {
  readonly node: PkgCache;
  readonly own: PkgCache;
  /** A read Node may turn out to make: `node` learns of it at `keep()`. */
  pending(): PkgCache & { keep(): void };
  forgetAbsent(): void;
  clear(): void;
}

export function createPackageMemory(): PackageMemory {
  const node = new SafeMap<string, PackageJson | null>();
  const found = new SafeMap<string, PackageJson>();
  return {
    node,
    own: {
      get(path) {
        const kept = node.get(path);
        return kept === undefined ? found.get(path) : kept;
      },
      set: (path, pkg) => pkg !== null && found.set(path, pkg),
    },
    pending() {
      const seen = new SafeMap<string, PackageJson | null>();
      return {
        get: (path) => node.get(path),
        set: (path, pkg) => seen.set(path, pkg),
        keep() {
          for (const [path, pkg] of seen) node.set(path, pkg);
        },
      };
    },
    forgetAbsent() {
      for (const [path, pkg] of node) if (pkg === null) node.delete(path);
    },
    clear() {
      node.clear();
      found.clear();
    },
  };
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
