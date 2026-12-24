/**
 * The files of a tree, for `grep -r`. FIELD-form {@link VfsDirent} (`.isDirectory` is a boolean).
 */

import type { FsSync } from '@riftydev/vfs';
import { syncMirror } from '@riftydev/vfs/internal';

/** One file or link; `loop`: a directory. */
export interface WalkEntry {
  /** Absolute VFS path. */
  path: string;
  /** Final path segment. */
  name: string;
  /** The entry itself is a symbolic link (ADR-0596). */
  isSymbolicLink: boolean;
  /** `follow` only: a directory already open above it (a link loop) — not descended. */
  loop?: true;
}

/**
 * Depth-first walk of the directory `root`: its files and links, each directory's entries sorted by
 * name.
 *
 * A link is a leaf (`grep -r`): never descended, so no loop. With `follow` (`grep -R`) a link is
 * taken as what it names; a directory whose real path is already open above it is yielded with
 * `loop` and not descended. A dangling link stays a link.
 *
 * A {@link VfsError} from a missing/invalid `root` propagates — callers map it
 * to the command's stderr + exit code.
 *
 * @param opts `follow` links; `enter` false: the directory of that name is passed over whole.
 */
export function* walk(
  root: string,
  opts: { follow?: boolean; enter?: (name: string) => boolean } = {},
  fs: FsSync = syncMirror(),
): Generator<WalkEntry> {
  const follow = opts.follow ?? false;
  /** Real paths of the directories open on the current branch (`follow` only). */
  const open = new Set<string>();

  function* descend(dir: string): Generator<WalkEntry> {
    const real = follow ? fs.realpathSync(dir) : '';
    open.add(real);
    const entries = [...fs.readdirSync(dir)].sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      // Appended, never normalized: a `..` in `root` stays for the view to take physically.
      const path = dir === '/' ? `/${entry.name}` : `${dir}/${entry.name}`;
      const isSymbolicLink = entry.isSymbolicLink === true;
      const isDirectory =
        isSymbolicLink && follow
          ? fs.statSyncOrNull(path)?.isDirectory === true
          : entry.isDirectory;
      const file = { path, name: entry.name, isSymbolicLink };
      if (!isDirectory) yield file;
      else if (opts.enter?.(entry.name) === false) continue;
      else if (follow && open.has(fs.realpathSync(path))) yield { ...file, loop: true };
      else yield* descend(path);
    }
    open.delete(real);
  }

  yield* descend(root);
}
