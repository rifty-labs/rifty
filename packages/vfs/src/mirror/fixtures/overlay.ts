// Test support: a view showing a read-only image beneath a store, shaped as the Workbench npm
// image's (`workbench/src/workers/npm-image.ts` `npmMount`, which `packages/vfs` cannot import).
import { VfsError } from '../../errors.ts';
import type { FsSync } from '../../fs-sync.ts';
import { dirnameNormalized } from '../../path.ts';
import type { VfsDirent } from '../../types.ts';

const byName = (a: VfsDirent, b: VfsDirent) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * `parents` are the image's directories until the store holds them: listed from both once it
 * does. `roots` (and below) are the image's, read-only. A write whose parent is still the image's
 * first creates it in the store (`mkdir -p`): every ancestor the view answered from the image
 * becomes a store node, with its own `ino` and times, and the one above it gains a link.
 */
export function overlay(
  store: FsSync,
  image: FsSync,
  parents: readonly string[],
  roots: readonly string[],
): FsSync {
  const dirs = new Set(parents);
  const owns = (path: string) => roots.some((root) => path === root || path.startsWith(`${root}/`));
  const held = (path: string) => {
    try {
      store.lstatSync(path);
      return true;
    } catch {
      return false;
    }
  };
  const virtual = (path: string) => dirs.has(path) && !held(path);
  const source = (path: string) => (owns(path) || virtual(path) ? image : store);
  const protect = (path: string, destructive: boolean) => {
    if (owns(path) || (destructive && dirs.has(path))) throw new VfsError('EROFS', path);
  };
  const create = (path: string, apply: () => void) => {
    try {
      apply();
    } catch (error) {
      if (!(error instanceof VfsError && error.code === 'ENOENT' && error.path === path))
        throw error;
      const dir = dirs.has(path) ? path : dirnameNormalized(path);
      if (!virtual(dir)) throw error;
      store.mkdirSync(dir, { recursive: true });
      apply();
    }
  };
  return {
    existsSync: (path) => source(path).existsSync(path),
    statSync: (path) => source(path).statSync(path),
    statSyncOrNull: (path) => source(path).statSyncOrNull(path),
    lstatSync: (path) => source(path).lstatSync(path),
    readlinkSync: (path) => source(path).readlinkSync(path),
    realpathSync: (path) => source(path).realpathSync(path),
    readFileBytesSync: (path) => source(path).readFileBytesSync(path),
    readFileRangeSync: (path, position, length) =>
      source(path).readFileRangeSync(path, position, length),
    readdirSync(path) {
      if (!dirs.has(path) || virtual(path)) return source(path).readdirSync(path);
      const entries = new Map(image.readdirSync(path).map((entry) => [entry.name, entry]));
      for (const entry of store.readdirSync(path)) entries.set(entry.name, entry);
      return [...entries.values()].sort(byName);
    },
    syncFile: (path) => store.syncFile(path),
    writeFileSync(path, data, mode) {
      protect(path, false);
      create(path, () => store.writeFileSync(path, data, mode));
    },
    writeFileRangeSync(path, data, position) {
      protect(path, false);
      return store.writeFileRangeSync(path, data, position);
    },
    mkdirSync(path, options) {
      protect(path, false);
      create(path, () => store.mkdirSync(path, options));
    },
    rmSync(path, options) {
      protect(path, true);
      store.rmSync(path, options);
    },
    renameSync(src, dst) {
      protect(src, true);
      protect(dst, true);
      create(dst, () => store.renameSync(src, dst));
    },
    copyFileSync(src, dst) {
      protect(dst, false);
      create(dst, () => store.copyFileSync(src, dst));
    },
    cpSync(src, dst, options) {
      protect(dst, false);
      create(dst, () => store.cpSync(src, dst, options));
    },
    symlinkSync(target, path) {
      protect(path, false);
      create(path, () => store.symlinkSync(target, path));
    },
    utimes(path, atimeMs, mtimeMs) {
      protect(path, false);
      store.utimes(path, atimeMs, mtimeMs);
    },
    lutimesSync(path, atimeMs, mtimeMs) {
      protect(path, false);
      store.lutimesSync(path, atimeMs, mtimeMs);
    },
    chmodSync(path, mode) {
      protect(path, false);
      store.chmodSync(path, mode);
    },
  };
}
