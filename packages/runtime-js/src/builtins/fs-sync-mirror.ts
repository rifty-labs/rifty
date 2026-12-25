/**
 * Re-export of the VFS sync mirror so the rest of the `fs` builtin can keep
 * its existing relative imports. The actual implementation now lives in
 * `@riftydev/vfs` so both runtime-js and runtime-wasi share one source of truth
 * without one runtime depending on the other (see CLAUDE.md layering rules).
 *
 * All from `@riftydev/vfs/internal`, which links no OPFS code (`syncMirror`, `joinPath` are
 * also public on `.`).
 */
import { isGuestDead } from '@riftydev/kernel/internal';
import { syncMirror as activeMirror } from '@riftydev/vfs/internal';

/** Asked first: a program in the middle of a computation learns here that it died, and its view goes. */
export const syncMirror: typeof activeMirror = () => {
  isGuestDead();
  return activeMirror();
};
export {
  joinPath,
  resetSyncMirror,
  setSyncMirror,
  MemoryFsSync,
} from '@riftydev/vfs/internal';
export type { FsSync } from '@riftydev/vfs';
