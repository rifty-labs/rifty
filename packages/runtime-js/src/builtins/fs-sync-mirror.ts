/**
 * Re-export of the VFS sync mirror so the rest of the `fs` builtin can keep
 * its existing relative imports. The actual implementation now lives in
 * `@riftydev/vfs` so both runtime-js and runtime-wasi share one source of truth
 * without one runtime depending on the other (see CLAUDE.md layering rules).
 *
 * All from `@riftydev/vfs/internal`, which links no OPFS code (`syncMirror`, `joinPath` are
 * also public on `.`).
 */
export {
  syncMirror,
  joinPath,
  resetSyncMirror,
  setSyncMirror,
  MemoryFsSync,
} from '@riftydev/vfs/internal';
export type { FsSync } from '@riftydev/vfs';
