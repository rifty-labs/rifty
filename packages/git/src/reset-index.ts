/**
 * The index takes a commit's entries: `git reset`, `git restore --staged`. isomorphic-git's
 * `resetIndex` knows no mode, so a link or an executable the disk has otherwise became a plain file,
 * and the next commit recorded that.
 */
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { UnmergedPathsError } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { named, pathspecMatch } from './pathspec.ts';
import { gitdirOf } from './repo-config.ts';
import { type Change, type Stat, changedPaths, same } from './switch-tree.ts';
import { GITLINK, NO_FILE, parentsOf } from './worktree-entry.ts';

/** The commit's files the caller wrote, each as it was right after. */
export type Written = Map<string, Stat>;

interface Selection {
  /** What these name in the commit or the index, alone. */
  readonly pathspecs?: readonly string[];
  /** Hears of a pathspec that names nothing before anything is written, and may throw. */
  readonly noMatch?: ((pathspec: string) => void) | undefined;
  /** What the commit does not have stays. */
  readonly overlay?: boolean;
  /** Status need not read these. */
  readonly written?: Written | undefined;
}

export interface IndexStages {
  /** 0: merged. Otherwise bits 0–2 are base, ours and theirs. */
  readonly mask: number;
  readonly submodule: boolean;
}

export async function indexStages(fs: GitFs, dir: string): Promise<Map<string, IndexStages>> {
  const gitdir = await gitdirOf(fs, dir);
  const paths = new Map<string, IndexStages>();
  await GitIndexManager.acquire(
    { fs: new FileSystem(fs), gitdir, cache: {}, allowUnmerged: true },
    async (index) => {
      for (const { path, mode, flags } of index.entriesFlat) {
        const bit = flags.stage ? 1 << (flags.stage - 1) : 0;
        // git takes the kind of the first stage there is.
        const { mask, submodule } = paths.get(path) ?? { mask: 0, submodule: mode === GITLINK };
        paths.set(path, { mask: mask | bit, submodule });
      }
    },
  );
  return paths;
}

/** What a conflict left in several stages. */
export async function unmergedPaths(fs: GitFs, dir: string): Promise<string[]> {
  const gitdir = await gitdirOf(fs, dir);
  let paths: string[] = [];
  await GitIndexManager.acquire({ fs: new FileSystem(fs), gitdir, cache: {} }, async (index) => {
    paths = index.unmergedPaths;
  });
  return paths;
}

/** The index has none of `paths` as conflict stages. */
export async function assertMerged(
  { fs, dir }: { readonly fs: GitFs; readonly dir: string },
  paths: readonly string[],
): Promise<void> {
  const unmerged = new Set(await unmergedPaths(fs, dir));
  const barred = paths.filter((path) => unmerged.has(path));
  if (barred.length > 0) throw new UnmergedPathsError(barred);
}

/** `ref`: none on an unborn branch. */
export async function resetIndex(
  { fs, dir }: { readonly fs: GitFs; readonly dir: string },
  ref: string | undefined,
  { pathspecs, noMatch, overlay, written }: Selection = {},
): Promise<void> {
  const cache = {};
  const target: Map<string, Change> =
    ref === undefined ? new Map() : await changedPaths({ fs, dir }, cache, undefined, ref);
  const gitdir = await gitdirOf(fs, dir);
  await GitIndexManager.acquire({ fs: new FileSystem(fs), gitdir, cache }, async (index) => {
    const staged = new Map(index.entries.map((entry) => [entry.path, entry]));
    for (const path of index.unmergedPaths) staged.delete(path);
    const known = [...new Set([...target.keys(), ...staged.keys(), ...index.unmergedPaths])];
    const matches = (filepath: string, spec: string): boolean =>
      [staged.get(filepath), target.get(filepath)?.to].some((entry) =>
        pathspecMatch(named({ filepath, mode: entry?.mode ?? 0 }), spec),
      );
    for (const spec of pathspecs ?? [])
      if (!known.some((path) => matches(path, spec))) noMatch?.(spec);
    const selected = (path: string): boolean =>
      pathspecs?.some((spec) => matches(path, spec)) ?? true;
    const write = [...target].flatMap(([path, { to }]) =>
      to && selected(path) && (written?.has(path) || !same(staged.get(path), to))
        ? [{ path, ...to }]
        : [],
    );
    const placed = new Set(write.map(({ path }) => path));
    const above = new Set([...placed].flatMap(parentsOf));
    for (const path of known) {
      const gone = !overlay && selected(path) && !target.has(path);
      // A file and a directory do not share a name.
      const barred = above.has(path) || parentsOf(path).some((parent) => placed.has(parent));
      if (gone || barred || placed.has(path)) index.delete({ filepath: path });
    }
    for (const { path, oid, mode } of write) {
      index.insert({ filepath: path, oid, stats: { ...(written?.get(path) ?? NO_FILE), mode } });
    }
  });
}
