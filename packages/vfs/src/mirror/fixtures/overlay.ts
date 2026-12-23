// Test support: a view showing a read-only image beneath a store, shaped as the Workbench npm
// image's (`workbench/src/workers/npm-image.ts` `npmMount`, which `packages/vfs` cannot import).
import { VfsError } from '../../errors.ts';
import type { FsSync } from '../../fs-sync.ts';
import { dirnameNormalized } from '../../path.ts';
import type { VfsDirent } from '../../types.ts';

const join = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
const byName = (a: VfsDirent, b: VfsDirent) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * `parents` are the image's directories until the store holds them: listed from both once it
 * does. `roots` (and below) are the image's, read-only. A write whose parent is still the image's
 * first creates it in the store (`mkdir -p`): every ancestor the view answered from the image
 * becomes a store node, with its own `ino` and times, and the one above it gains a link.
 * `hidden` (and below): store paths the view answers ENOENT for and leaves out of listings.
 */
export function overlay(
  store: FsSync,
  image: FsSync,
  parents: readonly string[],
  roots: readonly string[],
  hidden: readonly string[] = [],
): FsSync {
  const dirs = new Set(parents);
  const under = (list: readonly string[], path: string) =>
    list.some((top) => path === top || path.startsWith(`${top}/`));
  const owns = (path: string) => under(roots, path);
  /** The store's node at `path`; null: none (or not reachable in the store). */
  const stored = (path: string) => {
    try {
      return store.lstatSync(path);
    } catch {
      return null;
    }
  };
  const virtual = (path: string) => dirs.has(path) && stored(path) === null;
  // A tree: below a file or a link the view shows from the store, the store answers (ENOTDIR,
  // ELINK).
  const blocked = (path: string) => {
    for (let at = path; at !== '/'; ) {
      at = dirnameNormalized(at);
      if (!owns(at) && !under(hidden, at) && stored(at)?.isDirectory === false) return true;
    }
    return false;
  };
  /** Who answers `path`: null = hidden. */
  const answers = (path: string) => {
    if (blocked(path)) return store;
    if (under(hidden, path)) return null;
    return owns(path) || virtual(path) ? image : store;
  };
  const source = (path: string) => {
    const fs = answers(path);
    if (fs === null) throw new VfsError('ENOENT', path);
    return fs;
  };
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
    existsSync: (path) => answers(path)?.existsSync(path) ?? false,
    statSync: (path) => source(path).statSync(path),
    statSyncOrNull: (path) => answers(path)?.statSyncOrNull(path) ?? null,
    lstatSync: (path) => source(path).lstatSync(path),
    readlinkSync: (path) => source(path).readlinkSync(path),
    realpathSync: (path) => source(path).realpathSync(path),
    readFileBytesSync: (path) => source(path).readFileBytesSync(path),
    readFileRangeSync: (path, position, length) =>
      source(path).readFileRangeSync(path, position, length),
    readdirSync(path) {
      const shown = (entry: VfsDirent) => !under(hidden, join(path, entry.name)) || blocked(path);
      if (!dirs.has(path) || virtual(path)) return source(path).readdirSync(path).filter(shown);
      const entries = new Map(image.readdirSync(path).map((entry) => [entry.name, entry]));
      // A name the image owns is the image's, whatever the store holds there (as its `lstat`).
      for (const entry of store.readdirSync(path))
        if (!owns(join(path, entry.name))) entries.set(entry.name, entry);
      return [...entries.values()].filter(shown).sort(byName);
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
