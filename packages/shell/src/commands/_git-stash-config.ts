import type { GitFs } from '@riftydev/git';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';

/**
 * `fs` that keeps what is written to `root`'s config to itself. isomorphic-git's stash takes the
 * author from the config alone, and git's (from the environment, a default) must not reach the file.
 */
export function unwrittenConfig(fs: GitFs, root: string): GitFs {
  const config = normalizePath(joinPath(root, '.git/config'));
  let kept: Uint8Array | undefined;
  return {
    promises: {
      ...fs.promises,
      readFile: async (path, options) => {
        if (kept === undefined || normalizePath(path) !== config)
          return fs.promises.readFile(path, options);
        return options === undefined ? kept.slice() : new TextDecoder().decode(kept);
      },
      writeFile: async (path, data, options) => {
        if (normalizePath(path) !== config) return fs.promises.writeFile(path, data, options);
        kept = typeof data === 'string' ? new TextEncoder().encode(data) : data.slice();
      },
    },
  };
}
