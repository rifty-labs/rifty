import { primordials } from '@riftydev/io';
import type { FsStat, FsSync } from '@riftydev/vfs';

const { SafeMap, StringPrototypeSlice } = primordials;
const MANIFEST = '/package.json';

/** What the search for a module asks of the tree. */
export type ModuleTree = Pick<FsSync, 'existsSync' | 'readFileBytesSync' | 'statSyncOrNull'>;

/**
 * `statCache` and `requireDepth` of Node 24.16.0's `lib/internal/modules/cjs/loader.js` (MIT), to the
 * letter: what `require` found stays found while a module no `require` asked for runs, that is the
 * main one or a CommonJS one an `import` took. One that throws leaves it on until the next has run.
 * What was not found is asked for again.
 */
export interface StatCache {
  /** The tree as `require` searches it. A package.json is not kept: Node reads it past this cache. */
  readonly tree: ModuleTree;
  /** The last stat was answered from the cache. */
  readonly kept: boolean;
  /** `require`s under way. */
  depth: number;
  /** `_compile` is about to run a body. */
  begin(): void;
  /** It has returned. */
  end(): void;
  clear(): void;
}

export function createStatCache(vfs: FsSync): StatCache {
  const create = () => new SafeMap<string, FsStat>();
  let found: ReturnType<typeof create> | undefined;
  let kept = false;
  return {
    tree: {
      existsSync: vfs.existsSync.bind(vfs), // Bound: no frame of its own.
      readFileBytesSync: vfs.readFileBytesSync.bind(vfs),
      statSyncOrNull(path) {
        const known = found?.get(path);
        kept = known !== undefined;
        if (known !== undefined) return known;
        const stat = vfs.statSyncOrNull(path);
        if (stat !== null && StringPrototypeSlice(path, -MANIFEST.length) !== MANIFEST)
          found?.set(path, stat);
        return stat;
      },
    },
    get kept() {
      return kept;
    },
    depth: 0,
    begin() {
      if (this.depth === 0) found = create();
    },
    end() {
      if (this.depth === 0) found = undefined;
    },
    clear() {
      found = undefined;
    },
  };
}
