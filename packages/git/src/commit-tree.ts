/** The tree of the next commit, as git puts it together, and what a commit changed. */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import git, { type TreeEntry } from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import {
  BrokenBranchError,
  NoCommitCheckedOutError,
  UnmergedIndexError,
  isGitNotFound,
} from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { shallowOf } from './left-behind.ts';
import { countLines, isBinary } from './line-count.ts';
import { gitdirOf, parentsOf } from './switch-tree.ts';
import type { GitIdentity } from './types.ts';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** One file a commit takes from the disk. */
export interface TakenFile {
  readonly filepath: string;
  /** What `status` says: the file is on the disk; its bytes are not the ones of the index. */
  readonly there: boolean;
  readonly changed: boolean;
  /** The path that named it; none where that was `d/` or no path was given. */
  readonly by?: string;
}

export interface NextCommitInput {
  readonly take: readonly TakenFile[];
  /** Everything but `take` stays as HEAD has it, whatever is staged. */
  readonly only: boolean;
  readonly amend: boolean;
}

/** A commit put together; only objects are written, no ref and no index. */
export interface NextCommit {
  readonly tree: string;
  readonly parents: string[];
  /** The parent has the same tree, and the commit is no merge. */
  readonly empty: boolean;
  /** The index that goes with it, where the commit changes the one on the disk. */
  readonly index?: Uint8Array;
}

export interface CommitWords {
  readonly message: string;
  readonly author: GitIdentity;
  readonly committer: GitIdentity;
}

type Leaf = Pick<TreeEntry, 'mode' | 'oid' | 'type'>;

/** `base` with `leaves` put in, or out where one is undefined; undefined for an empty tree. */
async function treeWith(
  repo: { fs: GitFs; dir: string },
  base: string | undefined,
  leaves: ReadonlyMap<string, Leaf | undefined>,
): Promise<string | undefined> {
  const before = base === undefined ? [] : (await git.readTree({ ...repo, oid: base })).tree;
  // Names that are not UTF-8 are read with U+FFFD: written back they are others, or two are one.
  const odd = before.some(({ path }) => path.includes('\uFFFD'));
  if (odd && (await git.writeTree({ ...repo, tree: before })) !== base)
    throw new NotImplementedError('git.tree.name');
  const entries = new Map<string, TreeEntry>(before.map((entry) => [entry.path, entry]));
  const below = new Map<string, Map<string, Leaf | undefined>>();
  for (const [path, leaf] of leaves) {
    const slash = path.indexOf('/');
    if (slash < 0) {
      if (leaf !== undefined) entries.set(path, { path, ...leaf });
      else if (entries.get(path)?.type !== 'tree') entries.delete(path);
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

/** `fs` with one file in memory: what is written to it is `held()`, and the disk keeps its own. */
function holding(fs: GitFs, file: string): { fs: GitFs; held: () => Uint8Array | undefined } {
  const io = fs.promises;
  let bytes: Uint8Array | undefined;
  const readFile: typeof io.readFile = async (path, opts) =>
    path === file && bytes ? bytes : io.readFile(path, opts);
  const writeFile: typeof io.writeFile = async (path, data, opts) => {
    if (path !== file) return io.writeFile(path, data, opts);
    bytes = data as Uint8Array;
  };
  return { fs: { promises: { ...io, readFile, writeFile } }, held: () => bytes };
}

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * An extension whose name begins in lower case changes what the entries mean (`git help
 * gitformat-index`): isomorphic-git reads past it, and the commit would lose files. A name that is
 * not UTF-8 it would write back as another one.
 */
function assertWholeIndex(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12 || view.getUint32(4) !== 2) return; // isomorphic-git's own refusal
  let at = 12;
  for (let entries = view.getUint32(8); entries > 0; entries--) {
    // 62 bytes, the path, then NULs up to a multiple of eight.
    const end = bytes.indexOf(0, at + 62);
    if (!isUtf8(bytes.subarray(at + 62, end))) throw new NotImplementedError('git.index.name');
    at += (end - at + 8) & ~7;
  }
  for (; at < bytes.length - 20; at += 8 + view.getUint32(at + 4)) {
    const name = String.fromCharCode(...bytes.subarray(at, at + 4));
    if (/^[^A-Z]/.test(name)) throw new NotImplementedError(`git.index.${name}`);
  }
}

/** isomorphic-git reads a commit as UTF-8, whatever its `encoding`, and puts U+FFFD for the rest. */
async function assertUtf8(repo: { fs: GitFs; dir: string }, oid: string): Promise<void> {
  const { object } = await git.readObject({ ...repo, oid, format: 'content' });
  const bytes = object as Uint8Array;
  const [headers = ''] = new TextDecoder().decode(bytes).split('\n\n', 1);
  if (!isUtf8(bytes) || /^encoding (?!utf-?8$)/im.test(headers))
    throw new NotImplementedError('git.commit.encoding');
}

/** A branch whose file is there and says nothing is broken, not new: its history would be cut off. */
async function assertUnborn(repo: { fs: GitFs; dir: string }, gitdir: string): Promise<void> {
  const branch = await git.currentBranch({ ...repo, fullname: true });
  if (branch && (await repo.fs.promises.lstat(joinPath(gitdir, branch)).catch(absentOnProbe)))
    throw new BrokenBranchError(branch);
}

const LINK = 0o120000;
const FILE = 0o100644;
const EXEC = 0o100755;

/** Puts a commit together: the index it leaves, its tree and its parents. */
export async function nextCommit(
  fs: GitFs,
  dir: string,
  { take, only, amend }: NextCommitInput,
): Promise<NextCommit> {
  const repo = { fs, dir };
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  // The commit would lose the other parents, or the author of the one picked.
  for (const state of ['MERGE_HEAD', 'CHERRY_PICK_HEAD'])
    if (await io.lstat(joinPath(gitdir, state)).catch(absentOnProbe))
      throw new NotImplementedError(`git.commit.${state}`);
  const oid = await git.resolveRef({ ...repo, ref: 'HEAD' }).catch((error: unknown) => {
    if (isGitNotFound(error)) return undefined;
    throw error;
  });
  if (oid === undefined) await assertUnborn(repo, gitdir);
  const head = oid === undefined ? undefined : await git.readCommit({ ...repo, oid });
  if (amend && head) await assertUtf8(repo, head.oid);

  const file = joinPath(gitdir, 'index');
  const before = (await io.readFile(file).catch(absentOnProbe)) as Uint8Array | false;
  if (before) assertWholeIndex(before);
  const { fs: apart, held } = holding(fs, file);
  const reader = new FileSystem(fs);
  const setting = async (path: string): Promise<string> =>
    String(await git.getConfig({ ...repo, path }));
  const modesCount = (await setting('core.filemode')) !== 'false';
  const autocrlf = await setting('core.autocrlf');
  const staged = new Map<string, Leaf>();
  const indexed = { fs: new FileSystem(apart), gitdir, cache: {}, allowUnmerged: true };
  await GitIndexManager.acquire(indexed, async (index) => {
    const conflicts = new Set(index.unmergedPaths);
    for (const { filepath, there, changed, by = '' } of take) {
      const old = index.entriesMap.get(filepath);
      if (!only && old?.flags.assumeValid) continue;
      const path = joinPath(dir, filepath);
      // By path git takes what the path leads to, even through a link; not where that link is named.
      const seen = there || (only && (by === filepath || !index.entriesMap.has(by)));
      const stat = seen && (await io.lstat(path).catch(absentOnProbe));
      if (!stat) {
        if (old) index.delete({ filepath });
        continue;
      }
      if (stat.isDirectory()) throw new NoCommitCheckedOutError(filepath);
      const kept = old?.mode === FILE || old?.mode === EXEC ? old.mode : FILE;
      const told = stat.mode & 0o100 ? EXEC : FILE;
      const mode = stat.isSymbolicLink() ? LINK : modesCount ? told : kept;
      if (!changed && mode === old?.mode && !conflicts.has(filepath)) continue;
      const blob = stat.isSymbolicLink()
        ? new TextEncoder().encode(await io.readlink(path))
        : ((await reader.read(path, { autocrlf })) as Uint8Array | null);
      if (blob === null) throw new Error(`could not read '${filepath}'`);
      if (!old) {
        for (const up of parentsOf(filepath))
          if (index.entriesMap.has(up)) index.delete({ filepath: up });
        // Of a path it lacks isomorphic-git deletes what is below.
        index.delete({ filepath });
      }
      index.insert({
        filepath,
        stats: { ...stat, mode },
        oid: await git.writeBlob({ ...repo, blob }),
      });
    }
    if (index.unmergedPaths.length > 0) throw new UnmergedIndexError(index.unmergedPaths);
    for (const { path, oid, mode } of index.entries)
      staged.set(path, {
        oid,
        mode: mode.toString(8),
        type: mode === 0o160000 ? 'commit' : 'blob',
      });
  });
  const tree =
    (only
      ? await treeWith(
          repo,
          head?.commit.tree,
          new Map(take.map(({ filepath }) => [filepath, staged.get(filepath)])),
        )
      : await treeWith(repo, undefined, staged)) ?? (await git.writeTree({ ...repo, tree: [] }));
  // git reads a commit whose parents were not fetched as having none.
  const first = head && (await shallowOf(repo)).split('\n').includes(head.oid);
  const kept = first ? [] : (head?.commit.parent ?? []);
  const parents = amend ? kept : head ? [head.oid] : [];
  const [parent, ...others] = parents;
  const from =
    parent === undefined
      ? EMPTY_TREE
      : (await git.readCommit({ ...repo, oid: parent })).commit.tree;
  const after = held();
  return {
    tree,
    parents,
    empty: others.length === 0 && tree === from,
    ...(after ? { index: after } : {}),
  };
}

/** The branch has moved: the caller must not take the failure for one of the commit. */
export const madeBut = (oid: string, error: unknown): Error =>
  new Error(`the commit ${oid} is made, what follows it failed: ${error}`, { cause: error });

/** What git takes away after a commit: the state of a revert or a merge that ended with it. */
const ENDED = ['REVERT_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'SQUASH_MSG', 'AUTO_MERGE'];

/**
 * Writes the commit and the index beside the one there is, moves the branch, and puts the index in
 * its place: until the branch moves, a write that fails changes nothing.
 */
export async function makeCommit(
  fs: GitFs,
  dir: string,
  { tree, parents, index }: NextCommit,
  words: CommitWords,
): Promise<string> {
  const repo = { fs, dir };
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  // `index.rifty` is rifty's own name: whatever is there is overwritten.
  const [file, beside] = [joinPath(gitdir, 'index'), joinPath(gitdir, 'index.rifty')];
  const branch = await git.currentBranch({ ...repo, fullname: true });
  const oid = await git.writeCommit({ ...repo, commit: { ...words, tree, parent: parents } });
  try {
    if (index) await io.writeFile(beside, index);
    await git.writeRef({ ...repo, ref: branch || 'HEAD', value: oid, force: true });
  } catch (error) {
    if (index) await io.unlink(beside).catch(() => undefined);
    throw error;
  }
  try {
    if (index) await io.rename(beside, file);
    for (const state of ENDED) await io.unlink(joinPath(gitdir, state)).catch(absentOnProbe);
  } catch (error) {
    throw madeBut(oid, error);
  }
  return oid;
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
