import git, { type TreeEntry } from 'isomorphic-git';
import { FileSystem } from 'isomorphic-git/models';
import { byBytes } from './branch.ts';
import type { GitFs } from './fs-adapter.ts';
import { pathOf } from './history.ts';
import { countLines, isBinary } from './line-count.ts';
import type { BracketPath, PathPicker } from './types.ts';
import type { BlobRef } from './worktree-entry.ts';

type Repo = { fs: GitFs; dir: string; cache: object };

type Leaf = Pick<TreeEntry, 'mode' | 'oid' | 'type'>;

/** One file two trees differ in: no mode on a side it is not on, no lines of a binary file. */
export interface FileStat {
  readonly filepath: string;
  readonly oldMode?: string;
  readonly newMode?: string;
  readonly lines?: { readonly added: number; readonly deleted: number };
  /** Bytes on each side, where a binary file has another content. */
  readonly sizes?: readonly [before: number, after: number];
}

async function changedLeaves(
  repo: Repo,
  from: string | undefined,
  to: string,
  paths: readonly (string | BracketPath)[] | PathPicker,
  visit: (path: string, old?: Leaf, now?: Leaf) => Promise<void> | void,
) {
  const under = typeof paths === 'function' ? [] : paths.map(pathOf);
  const takes: PathPicker =
    typeof paths === 'function'
      ? paths
      : (file, submodule) =>
          under.length === 0 ||
          under.some(({ names, directory }) => {
            const path = names.join('/');
            return (
              path === '' ||
              (file === path && (!directory || submodule)) ||
              file.startsWith(`${path}/`)
            );
          });
  const tree = async (at: string): Promise<string> =>
    (await git.readCommit({ ...repo, oid: at })).commit.tree;
  const list = async (at: Leaf | undefined): Promise<Map<string, TreeEntry>> => {
    const entries = at?.type === 'tree' ? (await git.readTree({ ...repo, oid: at.oid })).tree : [];
    return new Map(entries.map((entry) => [entry.path, entry]));
  };
  const compare = async (path: string, before?: Leaf, after?: Leaf): Promise<void> => {
    if (before?.oid === after?.oid && before?.mode === after?.mode) return;
    if (before?.type === 'tree' || after?.type === 'tree') {
      const [was, is] = [await list(before), await list(after)];
      for (const name of new Set([...was.keys(), ...is.keys()]))
        await compare(path === '' ? name : `${path}/${name}`, was.get(name), is.get(name));
    }
    const [old, now] = [before, after].map((leaf) =>
      leaf && leaf.type !== 'tree' && takes(path, leaf.type === 'commit', true) ? leaf : undefined,
    );
    if (old || now) await visit(path, old, now);
  };
  const root = (at: string): Leaf => ({ mode: '040000', type: 'tree', oid: at });
  const before = from === undefined ? undefined : root(await tree(from));
  await compare('', before, root(await tree(to)));
}

/** Only changed leaves enter rename detection. */
export async function changedPairs(
  repo: Repo,
  from: string | undefined,
  to: string,
  paths: string[] | PathPicker,
) {
  const pairs: { filepath: string; before: BlobRef | undefined; after: BlobRef | undefined }[] = [];
  await changedLeaves(repo, from, to, paths, (filepath, old, now) => {
    const blob = (leaf?: Leaf) =>
      leaf && { filepath, oid: leaf.oid, mode: Number.parseInt(leaf.mode, 8) };
    pairs.push({ filepath, before: blob(old), after: blob(now) });
  });
  return pairs.sort((a, b) => byBytes(a.filepath, b.filepath));
}

/** What differs between two commits, or since an empty tree, by path. */
export async function changedFiles(
  { fs, dir, cache }: Repo,
  from: string | undefined,
  to: string,
  paths: readonly (string | BracketPath)[] | PathPicker,
  counted: boolean,
): Promise<FileStat[]> {
  // Wrapped once: isomorphic-git would do it for every object.
  const repo = { fs: new FileSystem(fs) as unknown as GitFs, dir, cache };
  const bytes = async (leaf: Leaf | undefined): Promise<Uint8Array> => {
    if (leaf === undefined) return new Uint8Array();
    if (leaf.type === 'commit') return new TextEncoder().encode(`Subproject commit ${leaf.oid}\n`);
    return (await git.readBlob({ ...repo, oid: leaf.oid })).blob;
  };
  const measured = async (old?: Leaf, now?: Leaf): Promise<Pick<FileStat, 'lines' | 'sizes'>> => {
    const [from, to] = [await bytes(old), await bytes(now)];
    if (!isBinary(from) && !isBinary(to)) return { lines: countLines(from, to) };
    return old?.oid === now?.oid ? {} : { sizes: [from.length, to.length] };
  };
  const stats: FileStat[] = [];
  await changedLeaves(repo, from, to, paths, async (filepath, old, now) => {
    stats.push({
      filepath,
      ...(old ? { oldMode: old.mode } : {}),
      ...(now ? { newMode: now.mode } : {}),
      ...(counted ? await measured(old, now) : {}),
    });
  });
  return stats.sort((a, b) => byBytes(a.filepath, b.filepath));
}
