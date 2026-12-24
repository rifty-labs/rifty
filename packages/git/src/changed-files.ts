import git, { type TreeEntry } from 'isomorphic-git';
import { byBytes } from './branch.ts';
import type { GitFs } from './fs-adapter.ts';
import { countLines, isBinary } from './line-count.ts';

type Leaf = Pick<TreeEntry, 'mode' | 'oid' | 'type'>;

/** One file two trees differ in: no mode on a side it is not on, no counts for a binary file. */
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
  fs: GitFs,
  dir: string,
  from: string | undefined,
  to: string,
  takes: (path: string) => boolean = () => true,
): Promise<FileStat[]> {
  const repo = { fs, dir, cache: {} };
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
  const stats: FileStat[] = [];
  const compare = async (path: string, before?: Leaf, after?: Leaf): Promise<void> => {
    if (before?.oid === after?.oid && before?.mode === after?.mode) return;
    if (before?.type === 'tree' || after?.type === 'tree') {
      const [was, is] = [await list(before), await list(after)];
      for (const name of new Set([...was.keys(), ...is.keys()]))
        await compare(path === '' ? name : `${path}/${name}`, was.get(name), is.get(name));
    }
    const [old, now] = [before, after].map((leaf) => (leaf?.type === 'tree' ? undefined : leaf));
    if ((old === undefined && now === undefined) || !takes(path)) return;
    const [from, to] = [await bytes(old), await bytes(now)];
    stats.push({
      filepath: path,
      ...(old ? { oldMode: old.mode } : {}),
      ...(now ? { newMode: now.mode } : {}),
      ...(!isBinary(from) && !isBinary(to)
        ? { lines: countLines(from, to) }
        : old?.oid === now?.oid
          ? {}
          : { sizes: [from.length, to.length] as const }),
    });
  };
  const root = (at: string): Leaf => ({ mode: '040000', type: 'tree', oid: at });
  await compare('', from === undefined ? undefined : root(await tree(from)), root(await tree(to)));
  return stats.sort((a, b) => byBytes(a.filepath, b.filepath));
}
