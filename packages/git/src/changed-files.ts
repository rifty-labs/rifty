import git, { type TreeEntry } from 'isomorphic-git';
import { FileSystem } from 'isomorphic-git/models';
import { byBytes } from './branch.ts';
import type { GitFs } from './fs-adapter.ts';
import { pathOf } from './history.ts';
import { countLines, isBinary } from './line-count.ts';
import type { BracketPath } from './types.ts';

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

/** What differs between two commits, or since an empty tree, by path. */
export async function changedFiles(
  { fs, dir, cache }: { fs: GitFs; dir: string; cache: object },
  from: string | undefined,
  to: string,
  paths: readonly (string | BracketPath)[] | ((path: string, submodule?: boolean) => boolean),
  counted: boolean,
): Promise<FileStat[]> {
  // Wrapped once: isomorphic-git would do it for every object.
  const repo = { fs: new FileSystem(fs) as unknown as GitFs, dir, cache };
  const under = typeof paths === 'function' ? [] : paths.map(pathOf);
  const takes =
    typeof paths === 'function'
      ? paths
      : (file: string, submodule?: boolean): boolean =>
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
  const compare = async (path: string, before?: Leaf, after?: Leaf): Promise<void> => {
    if (before?.oid === after?.oid && before?.mode === after?.mode) return;
    if (before?.type === 'tree' || after?.type === 'tree') {
      const [was, is] = [await list(before), await list(after)];
      for (const name of new Set([...was.keys(), ...is.keys()]))
        await compare(path === '' ? name : `${path}/${name}`, was.get(name), is.get(name));
    }
    const [old, now] = [before, after].map((leaf) => (leaf?.type === 'tree' ? undefined : leaf));
    if (
      (old === undefined && now === undefined) ||
      !takes(
        path,
        [old, now].some((leaf) => leaf?.type === 'commit'),
      )
    )
      return;
    stats.push({
      filepath: path,
      ...(old ? { oldMode: old.mode } : {}),
      ...(now ? { newMode: now.mode } : {}),
      ...(counted ? await measured(old, now) : {}),
    });
  };
  const root = (at: string): Leaf => ({ mode: '040000', type: 'tree', oid: at });
  const before = from === undefined ? undefined : root(await tree(from));
  await compare('', before, root(await tree(to)));
  return stats.sort((a, b) => byBytes(a.filepath, b.filepath));
}
