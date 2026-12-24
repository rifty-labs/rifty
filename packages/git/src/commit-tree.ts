/** The tree of the next commit, as git puts it together, and what a commit changed. */
import { joinPath } from '@riftydev/vfs/internal';
import git, { type TreeEntry } from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { UnmergedIndexError, isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { countLines, isBinary } from './line-count.ts';
import { gitdirOf } from './switch-tree.ts';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** Files to take from the worktree into the index; `gone` is no longer there. */
export type StagedForCommit = readonly { readonly filepath: string; readonly gone: boolean }[];

export interface NextTreeInput {
  /** Everything but these paths stays as HEAD has it, whatever is staged. */
  readonly only?: readonly string[];
  readonly amend: boolean;
}

export interface NextTree {
  readonly oid: string;
  /** The parent has the same tree, and the commit is no merge. */
  readonly empty: boolean;
}

type Leaf = Pick<TreeEntry, 'mode' | 'oid' | 'type'>;

/** `base` with `leaves` put in, or out where one is undefined; undefined for an empty tree. */
async function treeWith(
  repo: { fs: GitFs; dir: string },
  base: string | undefined,
  leaves: ReadonlyMap<string, Leaf | undefined>,
): Promise<string | undefined> {
  const before = base === undefined ? [] : (await git.readTree({ ...repo, oid: base })).tree;
  const entries = new Map<string, TreeEntry>(before.map((entry) => [entry.path, entry]));
  const below = new Map<string, Map<string, Leaf | undefined>>();
  for (const [path, leaf] of leaves) {
    const slash = path.indexOf('/');
    if (slash < 0) {
      if (leaf === undefined) entries.delete(path);
      else entries.set(path, { path, ...leaf });
      continue;
    }
    const name = path.slice(0, slash);
    const inside = below.get(name) ?? new Map<string, Leaf | undefined>();
    below.set(name, inside.set(path.slice(slash + 1), leaf));
  }
  for (const [path, inside] of below) {
    const at = entries.get(path);
    const oid = await treeWith(repo, at?.type === 'tree' ? at.oid : undefined, inside);
    if (oid !== undefined) entries.set(path, { path, mode: '040000', type: 'tree', oid });
    else if (at?.type === 'tree') entries.delete(path);
  }
  return entries.size === 0 ? undefined : git.writeTree({ ...repo, tree: [...entries.values()] });
}

/** Stages `take`; the answer puts the index back as it was. */
export async function stageForCommit(
  fs: GitFs,
  dir: string,
  take: StagedForCommit,
): Promise<() => Promise<void>> {
  if (take.length === 0) return async () => {};
  const file = joinPath(await gitdirOf(fs, dir), 'index');
  const before = await fs.promises.readFile(file).catch(absentOnProbe);
  const undo = async (): Promise<void> => {
    if (before) await fs.promises.writeFile(file, before);
    else await fs.promises.unlink(file).catch(absentOnProbe);
  };
  try {
    for (const { filepath, gone } of take) {
      if (gone) await git.remove({ fs, dir, filepath });
      else await git.add({ fs, dir, filepath, force: true });
    }
  } catch (error) {
    await undo();
    throw error;
  }
  return undo;
}

/** Writes the tree the next commit has with the index as it is. */
export async function nextTree(
  fs: GitFs,
  dir: string,
  { only, amend }: NextTreeInput,
): Promise<NextTree> {
  const repo = { fs, dir };
  const gitdir = await gitdirOf(fs, dir);
  const staged = new Map<string, Leaf>();
  const indexed = { fs: new FileSystem(fs), gitdir, cache: {}, allowUnmerged: true };
  await GitIndexManager.acquire(indexed, async (index) => {
    if (index.unmergedPaths.length > 0) throw new UnmergedIndexError(index.unmergedPaths);
    for (const { path, oid, mode } of index.entries)
      staged.set(path, {
        oid,
        mode: mode.toString(8),
        type: mode === 0o160000 ? 'commit' : 'blob',
      });
  });
  const head = await git
    .resolveRef({ ...repo, ref: 'HEAD' })
    .then((oid) => git.readCommit({ ...repo, oid }))
    .catch((error: unknown) => {
      if (isGitNotFound(error)) return undefined;
      throw error;
    });
  const oid =
    (only
      ? await treeWith(
          repo,
          head?.commit.tree,
          new Map(only.map((path) => [path, staged.get(path)])),
        )
      : await treeWith(repo, undefined, staged)) ?? (await git.writeTree({ ...repo, tree: [] }));
  const [parent, ...others] = amend ? (head?.commit.parent ?? []) : head ? [head.oid] : [];
  const from =
    parent === undefined
      ? EMPTY_TREE
      : (await git.readCommit({ ...repo, oid: parent })).commit.tree;
  return { oid, empty: others.length === 0 && oid === from };
}

/** One file two trees differ in: no mode on a side it is not on, no counts for a binary file. */
export interface FileStat {
  readonly filepath: string;
  readonly oldMode?: string;
  readonly newMode?: string;
  readonly lines?: { readonly added: number; readonly deleted: number };
}

/** What a commit changed since its first parent, by path. */
export async function commitStat(fs: GitFs, dir: string, oid: string): Promise<FileStat[]> {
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
    if (old === undefined && now === undefined) return;
    const [from, to] = [await bytes(old), await bytes(now)];
    stats.push({
      filepath: path,
      ...(old ? { oldMode: old.mode } : {}),
      ...(now ? { newMode: now.mode } : {}),
      ...(isBinary(from) || isBinary(to) ? {} : { lines: countLines(from, to) }),
    });
  };
  const root = (at: string): Leaf => ({ mode: '040000', type: 'tree', oid: at });
  const [parent] = (await git.readCommit({ ...repo, oid })).commit.parent;
  await compare(
    '',
    parent === undefined ? undefined : root(await tree(parent)),
    root(await tree(oid)),
  );
  return stats.sort((a, b) => (a.filepath < b.filepath ? -1 : 1));
}
