import type { FsSync } from '@riftydev/vfs';
import type { InstallStampClaimIo } from '../glue/install-stamp-authority.ts';
import { installTreeDir } from '../glue/install-stamp.ts';

/** A claim is no change of the tree: npm's Arborist takes `node_modules/.package-lock.json` for out of
 * date when a directory is newer. */
export function claimsKeepingTreeTime(
  fs: Pick<FsSync, 'statSyncOrNull' | 'utimes'>,
  { read, write, remove }: InstallStampClaimIo,
): InstallStampClaimIo {
  const keeping = (root: string, change: () => void) => {
    const tree = installTreeDir(root);
    const { isDirectory, atime = 0, mtime = 0 } = fs.statSyncOrNull(tree) ?? {};
    change();
    if (isDirectory && fs.statSyncOrNull(tree)?.mtime !== mtime) fs.utimes(tree, atime, mtime);
  };
  return Object.freeze<InstallStampClaimIo>({
    read,
    write: (root, data, options) => keeping(root, () => write(root, data, options)),
    remove: (root) => keeping(root, () => remove(root)),
  });
}
