/** System commands, with or without the npm image. Below the link view. */
import type { FsSync } from '@riftydev/vfs';
import { MemoryFsSync, VfsError, dirname } from '@riftydev/vfs/internal';
import { lstatOrNull } from '../glue/vfs-entries.ts';
import { contains } from './guest-layout.ts';

/** The same command image with no npm prefix. */
export function bashMount(store: FsSync, base = '', project?: string) {
  return readonlyMount(store, new MemoryFsSync(), base, new Set<string>(), [], 'bash', project);
}

export function readonlyMount(
  store: FsSync,
  image: FsSync,
  base: string,
  parents: Set<string>,
  roots: string[],
  label: string,
  /** Its root: a `/bin` inside it is the project's own, to list, commit and remove. */
  project?: string,
) {
  for (const dir of ['/bin', '/usr/bin']) {
    const bin = base + dir;
    const file = `${bin}/bash`;
    if (project !== undefined && contains(project, bin)) continue;
    // A project can own a program or an ancestor (including a symlink).
    const dirs = dir === '/bin' ? [bin] : [`${base}/usr`, bin];
    if (dirs.some((path) => lstatOrNull(store, path)?.isDirectory === false)) continue;
    if (lstatOrNull(store, file)) continue;
    image.mkdirSync(bin, { recursive: true });
    image.writeFileSync(file, new TextEncoder().encode('#!/usr/lib/rifty/bash\n'), 0o755);
    roots.push(file);
    parents.add(base || '/');
    for (const parent of dirs) parents.add(parent);
  }
  for (const path of parents) {
    const prior = lstatOrNull(store, path);
    if (prior && !prior.isDirectory) throw new Error(`${label}: not a directory: ${path}`);
  }
  for (const path of roots) {
    if (lstatOrNull(store, path)) throw new Error(`${label}: path already exists: ${path}`);
  }
  const owns = (path: string) => roots.some((root) => path === root || path.startsWith(`${root}/`));
  const virtual = (path: string) => parents.has(path) && !store.existsSync(path);
  return {
    virtual,
    source: (path: string) => (owns(path) || virtual(path) ? image : store),
    readdir(path: string) {
      if (!parents.has(path) || virtual(path)) return this.source(path).readdirSync(path);
      const entries = new Map(image.readdirSync(path).map((entry) => [entry.name, entry]));
      for (const entry of store.readdirSync(path)) entries.set(entry.name, entry);
      return [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },
    // Both stores name the destination on a missing parent. Only that miss precedes
    // creation: source, claim and backend refusals must leave the prefix virtual.
    create<T>(path: string, apply: () => T): T {
      try {
        return apply();
      } catch (error) {
        if (!(error instanceof VfsError && error.code === 'ENOENT' && error.path === path))
          throw error;
        const dir = parents.has(path) ? path : dirname(path);
        if (!virtual(dir)) throw error;
        store.mkdirSync(dir, { recursive: true });
        return apply();
      }
    },
    protect(path: string, destructive: boolean) {
      if (owns(path) || (destructive && parents.has(path)))
        throw new VfsError('EROFS', path, `EROFS: read-only ${label}: ${path}`);
    },
    copy(from: string, to: string, follow: boolean) {
      if (!owns(from)) return false;
      const stat = image.lstatSync(from);
      if (!follow && stat.isSymbolicLink) {
        const prior = lstatOrNull(store, to);
        if (prior?.isDirectory) throw new VfsError('EISDIR', to);
        if (prior) store.rmSync(to, {});
        store.symlinkSync(image.readlinkSync(from), to);
      } else store.writeFileSync(to, new Uint8Array(image.readFileBytesSync(from)), stat.mode);
      return true;
    },
  };
}
