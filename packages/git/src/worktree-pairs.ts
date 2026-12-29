import git, { type WalkerEntry } from 'isomorphic-git';
import { byBytes } from './branch.ts';
import type { GitFs } from './fs-adapter.ts';
import { selects } from './pathspec.ts';
import type { blobPairs } from './staged-names.ts';
import type { DiffPaths } from './types.ts';
import { diskMode, executableChanged } from './worktree-entry.ts';

/**
 * What tracked files on disk change against `ref`, or the index without one, and how to read either side.
 * `track`, `links`: `core.fileMode`, `core.symlinks`.
 */
export async function worktreePairs(
  { fs, dir, track, links }: { fs: GitFs; dir: string; track: boolean; links: boolean },
  readBlob: (oid: string) => Promise<Uint8Array>,
  pathspecs: DiffPaths = [],
  ref?: string,
) {
  const disk = new Map<string, WalkerEntry>();
  const read = async (oid: string) => (await disk.get(oid)?.content()) ?? readBlob(oid);
  const trees = [git.STAGE(), git.WORKDIR({ refresh: false })];
  if (ref !== undefined) trees.push(git.TREE({ ref }));
  const entries = await git.walk({
    fs,
    dir,
    trees,
    // walk lists children before map. Only the index admits worktree paths.
    iterate: (walk, children) => {
      const paths = [];
      for (const child of children) {
        const [stage, , tree] = child;
        if (stage) paths.push(walk(child));
        else if (tree) {
          const refOnly: WalkerEntry[] = [];
          refOnly[2] = tree;
          paths.push(walk(refOnly));
        }
      }
      return Promise.all(paths);
    },
    map: async (filepath, [stage, workdir, tree]) => {
      if (filepath === '.') return;
      const staged = await stage?.type();
      if (!selects(pathspecs, filepath, staged === 'commit')) return;
      const old = ref === undefined ? stage : tree;
      const before = (await old?.type()) === 'blob' ? old : undefined;
      const after = staged === 'blob' && (await workdir?.type()) === 'blob' ? workdir : undefined;
      if (!before && !after) return;
      const oldMode = await before?.mode();
      const mode = after && diskMode(await after.mode(), await stage?.mode(), track, links);
      const was =
        before && oldMode ? { filepath, mode: oldMode, oid: await before.oid() } : undefined;
      const now = after && mode ? { filepath, mode, oid: await after.oid() } : undefined;
      const same =
        oldMode && mode && !executableChanged(oldMode, mode) && oldMode >> 12 === mode >> 12;
      if (same && was?.oid === now?.oid) return;
      const shown = ref === undefined || selects(pathspecs, filepath, false, true);
      if (!shown && !now) return;
      if (now && after) disk.set(now.oid, after);
      return { filepath, before: shown ? was : undefined, after: now };
    },
  });
  // The walk goes by directories: `d/e` before `d.txt`.
  const pairs = entries as ReturnType<typeof blobPairs>;
  pairs.sort((a, b) => byBytes(a.filepath, b.filepath));
  return { pairs, read };
}
