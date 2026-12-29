/**
 * `git merge`, `cherry-pick` and the merge of a `pull`: the common ancestor ({@link mergeBases}),
 * the files ({@link threeWay}), the commit, then the files move as in a switch ({@link switchTree}),
 * then the branch. A refusal leaves files, index and refs as they were.
 */
import { NotImplementedError } from '@riftydev/io';
import git, { type TreeEntry } from 'isomorphic-git';
import {
  CheckoutConflictError,
  MergeRefusedError,
  MergeStoppedError,
  NotCommitError,
  PullTargetError,
} from './errors.ts';
import { readFetchHead } from './fetch-head.ts';
import type { Fetched } from './fetch.ts';
import type { GitFs } from './fs-adapter.ts';
import type { MergeLabels } from './line-merge.ts';
import { mergeBases } from './merge-base.ts';
import { type PullSettings, mergeFastForward, mergeOfPull, pullSettings } from './pull-settings.ts';
import { branchOf, readHead, refsMeant } from './refs.ts';
import { listRemotes } from './repo-config.ts';
import { shallowCommits } from './shallow.ts';
import { insideOf, switchTree } from './switch-tree.ts';
import { type ThreeWayResult, type TreeFile, threeWay } from './three-way.ts';
import type { CherryPickInput, MergeInput, MergeSummary, PullArgs } from './types.ts';

export interface MergeRepo {
  readonly fs: GitFs;
  readonly dir: string;
  resolveRevision(rev: string): Promise<string>;
  /** A tag stays one. */
  resolveObjectRevision(rev: string): Promise<string>;
  /** For a walk of the files. */
  statusFs(): GitFs;
  moveHeadTo(oid: string): Promise<void>;
  /** The host's word on every path of the commits, before anything is written. */
  preflight(refs: string[]): Promise<void>;
}
type Verb = 'merge' | 'cherry-pick';

/** What a commit without a parent began from. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export async function mergeRef(
  repo: MergeRepo,
  input: MergeInput,
  pull?: PullSettings,
): Promise<MergeSummary> {
  const { fs, dir } = repo;
  const { author, committer = author, cwd } = input;
  const feature = pull ? 'pull' : 'merge';
  if (input.theirs === 'FETCH_HEAD') return mergeFetched(repo, input);
  // Of an id a branch is called by it gives the name only: the id stands for itself.
  const [named] = await refsMeant(repo, input.theirs);
  const theirs = await repo.resolveRevision(input.theirs);
  const summary = { oid: theirs, alreadyMerged: false, fastForward: false, mergeCommit: false };
  const { ref, oid: ours } = await readHead(repo);
  // Into a branch without a commit git pulls no annotated tag.
  if (pull && ours === undefined && theirs !== input.theirs)
    throw new NotCommitError(input.theirs, 'tag');
  await repo.preflight([ours, theirs].filter((oid) => oid !== undefined));
  const bases = ours === undefined ? [] : await mergeBases(repo, ours, theirs);
  const said =
    pull && ours !== undefined
      ? await mergeOfPull(repo, pull, { ours, theirs, bases })
      : input.fastForward;
  let how = said ?? (await mergeFastForward(repo));
  // A pull takes what it brought all the same.
  if (ours === undefined && !pull && how === 'never') {
    const why = 'Non-fast-forward commit does not make sense into an empty head';
    throw new MergeStoppedError('refused', why);
  }
  if (bases.includes(theirs)) return { ...summary, oid: ours, alreadyMerged: true };
  const id = await repo.resolveObjectRevision(input.theirs);
  const read = await git.readObject({ fs, dir, oid: id, format: 'parsed' });
  const tag =
    read.type === 'tag'
      ? (read.object as { message: string; tag: string; object: string })
      : undefined;
  // A tag no ref here has by its name is kept in a merge commit.
  if (tag && how === 'allow') {
    const [here] = await refsMeant(repo, `refs/tags/${tag.tag}`);
    if (here?.oid !== id) how = 'never';
  }
  if (ours === undefined || (bases.includes(ours) && how !== 'never')) {
    await advance(repo, 'merge', ours, theirs, true, cwd);
    return { ...summary, fastForward: true };
  }
  // The other history goes first, but for what a pull itself was told.
  if (how === 'only' && (pull?.fastForward === 'only' || bases.length > 0))
    throw new MergeStoppedError('no-fast-forward', 'Not possible to fast-forward, aborting.');
  if (bases.length === 0)
    throw new MergeStoppedError('refused', 'refusing to merge unrelated histories');
  await refuseStaged(repo, 'merge', ours);
  const base = await oneBase(repo, bases);
  if (base === undefined) {
    throw new NotImplementedError(
      `git.${feature}.criss-cross`,
      `the merge was not started and your files are as they were: the branches have ${bases.length} best common ancestors, and those do not merge`,
    );
  }
  const labels = { ours: 'HEAD', theirs: input.theirs };
  // isomorphic-git refused most merges with two best ancestors: unseen renames must not let them through.
  const refs = { base, ours, theirs, wary: bases.length > 1 };
  const tree = await mergedTree(repo, refs, labels, feature, 'merge');
  const branch = branchOf(ref) ?? ref;
  // git leaves the name out for these two.
  const into = branch === 'main' || branch === 'master' ? '' : ` into ${branch}`;
  const subject = `${input.message ?? `Merge ${described(input.theirs, named?.ref)}`}${into}`;
  // An annotated tag brings its own message. Without one isomorphic-git gives the object less a letter.
  const hasMessage = tag && !tag.message.startsWith(`bject ${tag.object}\n`);
  const message = hasMessage ? `${subject}\n\n${tag.message}` : subject;
  const parent = [ours, theirs];
  const oid = await git.commit({
    ...{ fs, dir, message, tree, parent, author, committer },
    noUpdateBranch: true,
  });
  await advance(repo, 'merge', ours, oid, false, cwd);
  return { ...summary, oid, mergeCommit: true };
}

/** `git pull`: what the settings refuse is refused before `fetch`. */
export async function pullInto(
  repo: MergeRepo,
  args: PullArgs & Pick<MergeInput, 'author' | 'committer'>,
  fetch: () => Promise<Fetched>,
): Promise<void> {
  const { remote, author, committer, cwd } = args;
  const ref = branchOf((await readHead(repo)).ref);
  const settings = await pullSettings(repo, ref, args);
  const { fetchHead, description, forMerge, gone } = await fetch();
  if (!forMerge) {
    if (ref === undefined) throw new Error('You are not currently on a branch.');
    throw new PullTargetError(ref, remote, await listRemotes(repo.fs, repo.dir), gone);
  }
  if (fetchHead === null) throw new Error('git pull fetched no head');
  const message = `Merge ${description}`;
  await mergeRef(repo, { theirs: fetchHead, author, committer, message, cwd }, settings);
}

/** What the last fetch brought for a merge; a branch called `FETCH_HEAD` does not go for it. */
async function mergeFetched(repo: MergeRepo, input: MergeInput): Promise<MergeSummary> {
  const [one, ...more] = (await readFetchHead(repo)).filter(({ forMerge }) => forMerge);
  if (one === undefined) {
    if ((await readHead(repo)).oid === undefined)
      throw new Error('FETCH_HEAD - not something we can merge');
    return { alreadyMerged: true, fastForward: false, mergeCommit: false };
  }
  if (more.length > 0) {
    throw new NotImplementedError(
      'git.merge.fetch-head',
      `the merge was not started and your files are as they were: the last fetch brought ${more.length + 1} branches to merge at once; merge them one by one`,
    );
  }
  // git leaves out that it came from here.
  const message = input.message ?? `Merge ${one.description.replace(/ of \.$/, '')}`;
  return mergeRef(repo, { ...input, theirs: one.oid, message });
}

export async function cherryPick(repo: MergeRepo, input: CherryPickInput): Promise<string> {
  const { fs, dir } = repo;
  const { commit } = await git.readCommit({ fs, dir, oid: input.oid });
  const parents = (await shallowCommits(repo)).has(input.oid) ? [] : commit.parent;
  const [base = EMPTY_TREE, second] = parents;
  if (second !== undefined) {
    throw new NotImplementedError('git.cherry-pick.mainline', `${input.oid} is a merge`);
  }
  const { oid: ours } = await readHead(repo);
  // git takes the commit's files as they are.
  if (ours === undefined) throw new NotImplementedError('git.cherry-pick.unborn');
  await repo.preflight([ours, input.oid, ...parents]);
  await refuseStaged(repo, 'cherry-pick', ours);
  const subject = commit.message.split('\n', 1)[0];
  const labels = { ours: 'HEAD', theirs: `${input.oid.slice(0, 7)} (${subject})` };
  const refs = { base, ours, theirs: input.oid };
  const tree = await mergedTree(repo, refs, labels, 'cherry-pick', 'cherry-pick');
  if (tree === (await git.readCommit({ fs, dir, oid: ours })).commit.tree) {
    throw new MergeStoppedError(
      'empty',
      'The previous cherry-pick is now empty, possibly due to conflict resolution.',
    );
  }
  const made = await git.commit({
    fs,
    dir,
    message: commit.message,
    tree,
    parent: [ours],
    author: commit.author,
    committer: input.committer,
    noUpdateBranch: true,
  });
  await advance(repo, 'cherry-pick', ours, made, false, input.cwd);
  return made;
}

/**
 * What a merge starts from: the best common ancestor, or two of them merged, as git does it.
 * None when they conflict: git goes on with the markers in the files.
 */
async function oneBase(repo: MergeRepo, bases: string[]): Promise<string | undefined> {
  const [one, two, third] = bases;
  if (two === undefined) return one ?? EMPTY_TREE;
  if (third !== undefined) return undefined;
  const base = await oneBase(repo, await mergeBases(repo, one as string, two));
  if (base === undefined) return undefined;
  const refs = { base, ours: one as string, theirs: two };
  const merged = await threeWay(repo, refs, { ours: '', theirs: '' }, true);
  if (merged.conflicts.length + merged.unsupported.length > 0) return undefined;
  return writeMerged(repo, refs.ours, merged);
}

/** How a merge commit names what it merged (`git fmt-merge-msg`). */
function described(theirs: string, name: string | undefined): string {
  if (name?.startsWith('refs/heads/')) return `branch '${theirs}'`;
  if (name?.startsWith('refs/tags/')) return `tag '${theirs}'`;
  if (name?.startsWith('refs/remotes/')) return `remote-tracking branch '${theirs}'`;
  return `commit '${theirs}'`;
}

/** The tree of the merge, or a refusal that names every path without a result. */
async function mergedTree(
  { fs, dir }: MergeRepo,
  refs: { base: string; ours: string; theirs: string; wary?: boolean },
  labels: MergeLabels,
  feature: Verb | 'pull',
  what: Verb,
): Promise<string> {
  const merged = await threeWay({ fs, dir }, refs, labels, refs.wary);
  if (!Array.isArray(merged.renameConflicts)) {
    const { deleted, added } = merged.renameConflicts;
    throw new NotImplementedError(
      `git.${feature}.rename-limit`,
      `the ${what} was not started: ${deleted} deleted and ${added} added files exceed 100000 rename comparisons; merge in smaller parts`,
    );
  }
  if (merged.renameConflicts.length) {
    throw new NotImplementedError(
      `git.${feature}.rename-conflict`,
      `the ${what} was not started: a rename may conflict. Paths: ${merged.renameConflicts.join(', ')}`,
    );
  }
  const paths = [...merged.conflicts.map(({ path }) => path), ...merged.unsupported];
  const files = [...new Set(paths)].sort();
  if (files.length > 0) {
    throw new NotImplementedError(
      `git.${feature}.conflict`,
      `the ${what} was not started and your files are as they were: rifty cannot stop at a conflict. Conflicts: ${files.join(', ')}`,
    );
  }
  return writeMerged({ fs, dir }, refs.ours, merged);
}

async function writeMerged(
  { fs, dir }: Pick<MergeRepo, 'fs' | 'dir'>,
  ours: string,
  { entries, blobs }: ThreeWayResult,
): Promise<string> {
  for (const blob of blobs.values()) await git.writeBlob({ fs, dir, blob });
  const { commit } = await git.readCommit({ fs, dir, oid: ours });
  const tree = await changeTree({ fs, dir }, commit.tree, [...entries]);
  return tree ?? git.writeTree({ fs, dir, tree: [] });
}

type Entries = [path: string, file: TreeFile | null][];

/** `tree` with the entries put in; none when it empties. */
async function changeTree(
  repo: { fs: GitFs; dir: string },
  tree: string | undefined,
  entries: Entries,
): Promise<string | undefined> {
  const files = tree === undefined ? [] : (await git.readTree({ ...repo, oid: tree })).tree;
  const names = new Map(files.map((entry) => [entry.path, entry]));
  const below = new Map<string, Entries>();
  for (const [path, file] of entries) {
    const slash = path.indexOf('/');
    if (slash !== -1) {
      const name = path.slice(0, slash);
      below.set(name, [...(below.get(name) ?? []), [path.slice(slash + 1), file]]);
    } else if (file === null) names.delete(path);
    else {
      const type = file.mode === 0o160000 ? 'commit' : 'blob';
      names.set(path, { mode: file.mode.toString(8), path, oid: file.oid, type });
    }
  }
  for (const [path, inside] of below) {
    const was = names.get(path);
    const oid = await changeTree(repo, was?.type === 'tree' ? was.oid : undefined, inside);
    if (oid !== undefined) names.set(path, { mode: '040000', path, oid, type: 'tree' });
    else if (was?.type === 'tree') names.delete(path);
  }
  const stays = ({ path, mode, oid }: TreeEntry): boolean =>
    names.get(path)?.oid === oid && names.get(path)?.mode === mode;
  if (tree !== undefined && names.size === files.length && files.every(stays)) return tree;
  // An empty directory stays only in a tree nothing changes, as in git after `reset --hard`.
  const full = [...names.values()].filter(({ type, oid }) => type !== 'tree' || oid !== EMPTY_TREE);
  return full.length === 0 ? undefined : git.writeTree({ ...repo, tree: full });
}

async function advance(
  { fs, dir, moveHeadTo }: MergeRepo,
  verb: Verb,
  from: string | undefined,
  to: string,
  fastForward: boolean,
  cwd: string | undefined,
): Promise<void> {
  const move = { fs, dir, from, to, force: false, cwd: insideOf(dir, cwd), recurses: false };
  await switchTree(move).catch((cause) => {
    if (!(cause instanceof CheckoutConflictError)) throw cause;
    throw new MergeRefusedError(verb, fastForward, [], cause);
  });
  await moveHeadTo(to);
}

/** With any path the index has otherwise than HEAD git makes no commit of its own. */
async function refuseStaged({ fs, dir }: MergeRepo, verb: Verb, ours: string): Promise<void> {
  const staged: string[] = await git.walk({
    fs,
    dir,
    trees: [git.TREE({ ref: ours }), git.STAGE()],
    map: async (path, entries) => {
      const [head, index] = await Promise.all(
        entries.map(async (entry) =>
          entry && (await entry.type()) !== 'tree'
            ? `${await entry.mode()} ${await entry.oid()}`
            : undefined,
        ),
      );
      return head === index ? undefined : path;
    },
  });
  if (staged.length > 0) throw new MergeRefusedError(verb, false, staged);
}
