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
import { pendingOperation } from './merge-state.ts';
import { getSwitch, gitdirOf, tracksFileMode } from './repo-config.ts';
import { resetIndex } from './reset-index.ts';
import { shallowCommits } from './shallow.ts';
import type { GitIdentity } from './types.ts';
import { parentsOf, worktreeMode } from './worktree-entry.ts';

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
  /** Give hooks a complete index, even on an unborn branch. */
  readonly forHook?: boolean;
}

/** A commit put together; only objects are written, no ref and no index. */
export interface NextCommit {
  readonly tree: string;
  readonly parents: string[];
  readonly mergeHead?: string;
  /** The parent has the same tree, and the commit is no merge. */
  readonly empty: boolean;
  /** The index that goes with it, where the commit changes the one on the disk. */
  readonly index?: Uint8Array;
  readonly hookIndex?: Uint8Array;
}

export interface CommitWords {
  readonly message: string;
  readonly author: GitIdentity;
  readonly committer: GitIdentity;
}

/** A file without a mode keeps the one `base` has, 100644 of a new one. */
type Leaf = Pick<TreeEntry, 'oid' | 'type'> & { readonly mode?: string };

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
      const mode = entries.get(path)?.mode === '100755' ? '100755' : '100644';
      if (leaf !== undefined) entries.set(path, { path, mode, ...leaf });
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
export function holding(
  fs: GitFs,
  file: string,
): { fs: GitFs; held: () => Uint8Array | undefined } {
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
export function assertWholeIndex(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12) return;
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

/** Puts a commit together: the index it leaves, its tree and its parents. */
export async function nextCommit(
  fs: GitFs,
  dir: string,
  { take, only, amend, forHook }: NextCommitInput,
): Promise<NextCommit> {
  const repo = { fs, dir };
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  const pending = await pendingOperation(repo, 'commit');
  if (pending?.kind === 'cherry-pick') throw new NotImplementedError('git.commit.CHERRY_PICK_HEAD');
  if (pending && (amend || only)) throw new NotImplementedError('git.commit.partial-merge');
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
  const track = await tracksFileMode(fs, dir);
  const autocrlf = await getSwitch(fs, dir, 'core.autocrlf');
  const staged = new Map<string, Leaf>();
  let initial: Uint8Array | undefined;
  const indexed = { fs: new FileSystem(apart), gitdir, cache: {}, allowUnmerged: true };
  await GitIndexManager.acquire(indexed, async (index) => {
    if (forHook && !before) initial = await index.toObject();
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
      const ours = old?.stages[2] ?? old; // Its mode counts in a conflict.
      const mode = stat.isSymbolicLink() ? 0o120000 : worktreeMode(stat.mode, ours?.mode, track);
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
  // With core.fileMode off a commit by path has no mode to go by: a staged one stays staged.
  const own = (leaf?: Leaf): Leaf | undefined =>
    track || !leaf?.mode?.startsWith('100') ? leaf : { oid: leaf.oid, type: leaf.type };
  const tree =
    (only
      ? await treeWith(
          repo,
          head?.commit.tree,
          new Map(take.map(({ filepath }) => [filepath, own(staged.get(filepath))])),
        )
      : await treeWith(repo, undefined, staged)) ?? (await git.writeTree({ ...repo, tree: [] }));
  // git reads a commit whose parents were not fetched as having none.
  const first = head && (await shallowCommits(repo)).has(head.oid);
  const kept = first ? [] : (head?.commit.parent ?? []);
  const parents = amend ? kept : head ? [head.oid] : [];
  if (pending) {
    if (!head) throw new NotImplementedError('git.commit.unborn-merge');
    const other = await git.readCommit({ ...repo, oid: pending.oid }).catch((error: unknown) => {
      if (!isGitNotFound(error)) throw error;
      throw new CorruptMergeHead(pending.oid);
    });
    if (head.commit.parent.slice(1).includes(other.oid))
      throw new NotImplementedError(
        'git.commit.already-merged',
        'MERGE_HEAD remains after a completed merge',
      );
    parents.push(other.oid);
  }
  const [parent, ...others] = parents;
  const from =
    parent === undefined
      ? EMPTY_TREE
      : (await git.readCommit({ ...repo, oid: parent })).commit.tree;
  const after = held();
  // A partial commit leaves unrelated entries staged. Its hooks see only HEAD + take.
  if (only && forHook) await resetIndex({ fs: apart, dir }, tree);
  return {
    tree,
    parents,
    ...(pending ? { mergeHead: pending.oid } : {}),
    empty: others.length === 0 && tree === from,
    ...(after ? { index: after } : {}),
    ...(forHook ? { hookIndex: held() ?? (before || initial) } : {}),
  };
}

/** The branch has moved: the caller must not take the failure for one of the commit. */
export const madeBut = (oid: string, error: unknown): Error =>
  new Error(`the commit ${oid} is made, what follows it failed: ${error}`, { cause: error });

export class CorruptMergeHead extends Error {
  constructor(oid: string) {
    super(`Corrupt MERGE_HEAD file (${oid})`);
  }
}

export class IndexPublicationError extends Error {
  constructor(oid: string, file: string, cause: unknown) {
    super(
      `repository has been updated, but unable to write
new index file. Check that disk is not full and quota is
not exceeded, and then "git restore --staged :/" to recover.
In rifty use "git restore --staged ." from the repository root to reset to HEAD.
To keep staged changes outside commit ${oid}, recover the prepared index from '${file}'.`,
      { cause },
    );
  }
}

/** What git takes away after a commit: the state of a revert or a merge that ended with it. */
const ENDED = ['REVERT_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'SQUASH_MSG', 'AUTO_MERGE'];

/**
 * Writes the commit and the index beside the one there is, moves the branch, and puts the index in
 * its place: until the branch moves, a write that fails changes nothing.
 */
export async function makeCommit(
  fs: GitFs,
  dir: string,
  { tree, parents, index, hookIndex, mergeHead }: NextCommit,
  words: CommitWords,
): Promise<string> {
  const repo = { fs, dir };
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  // A hook can end a merge without moving HEAD.
  const pending = await pendingOperation(repo, 'commit');
  if (pending?.kind === 'cherry-pick' || pending?.oid !== mergeHead)
    throw new NotImplementedError('git.commit.operation-changed');
  // An index prepared by hooks may contain work not in the commit. Keep it recoverable on rename failure.
  const file = joinPath(gitdir, 'index');
  const beside = joinPath(gitdir, hookIndex ? `index.rifty-${crypto.randomUUID()}` : 'index.rifty');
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
  } catch (error) {
    if (hookIndex) throw new IndexPublicationError(oid, beside, error);
    throw madeBut(oid, error);
  }
  try {
    if (mergeHead) await io.unlink(joinPath(gitdir, 'MERGE_HEAD'));
    for (const state of ENDED) await io.unlink(joinPath(gitdir, state)).catch(absentOnProbe);
  } catch (error) {
    throw madeBut(oid, error);
  }
  return oid;
}
