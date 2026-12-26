import { VfsError } from '../errors.ts';
import type { FsSync, OpenFile } from '../fs-sync.ts';

/** What a layer over a store adds to the store's open files; absent = nothing. */
export interface OpenFileLayer {
  /** The store's path of the file in the layer's namespace; `null`: not shown there. */
  readonly path?: (storePath: string) => string | null;
  /** Around every call (error mapping). */
  readonly call?: <T>(run: () => T) => T;
  /** Around each change of a file that has a name: `path` its path in the store now. */
  readonly change?: <T>(path: string, kind: 'write' | 'utimes' | 'chmod', run: () => T) => T;
}

/** `file` of the store below, as the layer over it hands it out. */
export function layeredFile(file: OpenFile, layer: OpenFileLayer): OpenFile {
  const call = layer.call ?? ((run) => run());
  const change = <T>(kind: 'write' | 'utimes' | 'chmod', run: () => T): T =>
    call(() => {
      const path = layer.change && file.pathSync();
      // No name left: a file no path policy, journal or publication speaks of.
      return layer.change && typeof path === 'string' ? layer.change(path, kind, run) : run();
    });
  return {
    ino: file.ino,
    pathSync: () => {
      const path = call(() => file.pathSync());
      return path === null || !layer.path ? path : layer.path(path);
    },
    readRangeSync: (position, length) => call(() => file.readRangeSync(position, length)),
    statSync: () => call(() => file.statSync()),
    syncFile: (now) => call(() => file.syncFile(now)),
    closeSync: () => file.closeSync(),
    writeRangeSync: (data, position) => change('write', () => file.writeRangeSync(data, position)),
    truncateSync: (size) => change('write', () => file.truncateSync(size)),
    utimes: (atime, mtime) => change('utimes', () => file.utimes(atime, mtime)),
    chmodSync: (mode) => change('chmod', () => file.chmodSync(mode)),
  };
}

/**
 * A directory `layer` shows with no store entry of its own (a mount's ancestor), open: nothing moves
 * or removes it, so its calls go by path.
 */
export function shownDirectory(layer: FsSync, path: string): OpenFile {
  const refused = () => {
    throw new VfsError('EISDIR', path);
  };
  return {
    ino: layer.statSync(path).metadata?.ino ?? 0,
    pathSync: () => path,
    readRangeSync: refused,
    writeRangeSync: refused,
    truncateSync: refused,
    statSync: () => layer.statSync(path),
    utimes: (atime, mtime) => layer.utimes(path, atime, mtime),
    chmodSync: (mode) => layer.chmodSync(path, mode),
    syncFile: () => undefined,
    closeSync() {},
  };
}
