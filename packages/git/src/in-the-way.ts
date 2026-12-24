import type { CheckoutRefusal } from './errors.ts';

/** Paths are relative to the worktree, `/` between names. */
export type Why = 'untracked-overwritten' | 'untracked-removed';
export interface Refusal {
  readonly why: CheckoutRefusal;
  readonly path: string;
}
export interface Worktree {
  /** The files the index has, by path, in its order. */
  readonly indexed: ReadonlyMap<string, unknown>;
  /** The directory of the caller. `undefined`: the top of the worktree, or outside it. */
  readonly cwd: string | undefined;
  /** What stands at `path`: `stat` false: nothing. `above`: the file or link in the place of a directory over it. */
  at(path: string): Promise<{ above?: string; stat: { isDirectory(): boolean } | false }>;
  /** The names in a directory. */
  names(directory: string): Promise<readonly string[]>;
  /** The disk has a file of the index as the index has it, or it is gone from the disk. */
  unchanged(path: string): Promise<boolean>;
  /** The switch takes the file or link at `path` away, or is refused for it already. */
  leaves(path: string): boolean;
}

/**
 * What of the user's a switch of branches would lose at `path`, which the index does not know.
 * `undefined`: nothing. As live git 2.53 answers, but stricter: a file the ignore rules cover (git
 * overwrites it; backlog `shell/git-ignore-matching`), a `.git` of any kind in the directory, and
 * the caller below a directory that a file replaces are in the way too.
 */
export async function inTheWay(
  path: string,
  why: Why,
  tree: Worktree,
): Promise<Refusal | undefined> {
  const { above, stat } = await tree.at(path);
  if (above !== undefined) return tree.leaves(above) ? undefined : { why, path: above };
  if (!stat) return undefined;
  if (!stat.isDirectory()) return { why, path };

  const below = `${path}/`;
  for (const file of tree.indexed.keys()) {
    if (file.startsWith(below) && !(await tree.unchanged(file)))
      return { why: 'changed', path: file };
  }
  if (await holdsUnknown(path, tree)) return { why: 'directory', path };

  const { cwd } = tree;
  // A directory only removed may stay for a caller further down; one that a file replaces may not.
  if (cwd === path || (why === 'untracked-overwritten' && cwd?.startsWith(below)))
    return { why: 'cwd', path: cwd };
  return undefined;
}

/** Whether anything but directories and files of the index is in `top`, however deep. */
async function holdsUnknown(top: string, tree: Worktree): Promise<boolean> {
  const directories = [top];
  // The loop also visits what it appends.
  for (const directory of directories) {
    const names = await tree.names(directory);
    if (names.includes('.git')) return true;
    for (const name of names) {
      const path = `${directory}/${name}`;
      if (tree.indexed.has(path)) continue;
      const { stat } = await tree.at(path);
      if (!stat) continue; // Gone since the directory was read.
      if (!stat.isDirectory()) return true;
      directories.push(path);
    }
  }
  return false;
}
