/**
 * `git merge`, `cherry-pick` and the merge of a `pull`. isomorphic-git makes the commit and moves
 * nothing; then the files move as in a switch ({@link switchTree}), then the branch. A refusal
 * leaves files, index and refs as they were.
 */
import { NotImplementedError } from '@riftydev/io';
import git, { Errors } from 'isomorphic-git';
import { CheckoutConflictError, MergeRefusedError, MergeStoppedError } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { mergeFastForward } from './pull-settings.ts';
import { insideOf, switchTree } from './switch-tree.ts';
import type { CherryPickInput, MergeInput, MergeSummary } from './types.ts';

export interface MergeRepo {
  readonly fs: GitFs;
  readonly dir: string;
  moveHeadTo(oid: string): Promise<void>;
}
type Verb = 'merge' | 'cherry-pick';

export async function mergeRef(
  repo: MergeRepo,
  input: MergeInput,
  feature: 'merge' | 'pull' = 'merge',
): Promise<MergeSummary> {
  const { fs, dir } = repo;
  const { theirs, author, committer = author, message, cwd } = input;
  const how = input.fastForward ?? (await mergeFastForward(repo));
  const made = await git
    .merge({
      ...{ fs, dir, theirs, author, committer, message, noUpdateBranch: true },
      fastForward: how !== 'never',
      fastForwardOnly: how === 'only',
    })
    .catch((error: unknown) => {
      // Without one common ancestor neither side is it.
      const { FastForwardError, MergeNotSupportedError } = Errors;
      if (
        how === 'only' &&
        (error instanceof FastForwardError || error instanceof MergeNotSupportedError)
      )
        throw new MergeStoppedError('no-fast-forward', 'Not possible to fast-forward, aborting.');
      return refuseConflict(feature, 'merge')(error);
    });
  const { oid, alreadyMerged = false, fastForward = false, mergeCommit = false } = made;
  if (oid && !alreadyMerged) await advance(repo, 'merge', oid, fastForward, cwd);
  return { oid, alreadyMerged, fastForward, mergeCommit };
}

export async function cherryPick(repo: MergeRepo, input: CherryPickInput): Promise<string> {
  const { fs, dir } = repo;
  const { oid, committer, cwd } = input;
  const made = await git
    .cherryPick({ fs, dir, oid, committer, noUpdateBranch: true })
    .catch(refuseConflict('cherry-pick', 'cherry-pick'));
  await advance(repo, 'cherry-pick', made, false, cwd);
  return made;
}

async function advance(
  { fs, dir, moveHeadTo }: MergeRepo,
  verb: Verb,
  to: string,
  fastForward: boolean,
  cwd: string | undefined,
): Promise<void> {
  const staged = fastForward ? [] : await stagedChanges(fs, dir);
  if (staged.length > 0) throw new MergeRefusedError(verb, fastForward, staged);
  const from = await git.resolveRef({ fs, dir, ref: 'HEAD' });
  if (verb === 'cherry-pick') {
    const [was, is] = await Promise.all([from, to].map((oid) => git.readCommit({ fs, dir, oid })));
    if (was?.commit.tree === is?.commit.tree)
      throw new MergeStoppedError(
        'empty',
        'The previous cherry-pick is now empty, possibly due to conflict resolution.',
      );
  }
  await switchTree({ fs, dir, from, to, force: false, cwd: insideOf(dir, cwd) }).catch((cause) => {
    if (!(cause instanceof CheckoutConflictError)) throw cause;
    throw new MergeRefusedError(verb, fastForward, [], cause);
  });
  await moveHeadTo(to);
}

/** Paths the index has otherwise than HEAD: with any of them git makes no commit of its own. */
function stagedChanges(fs: GitFs, dir: string): Promise<string[]> {
  return git.walk({
    fs,
    dir,
    trees: [git.TREE({ ref: 'HEAD' }), git.STAGE()],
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
}

/**
 * isomorphic-git finds the conflicts before it writes anything, and still says "Fix conflicts then
 * commit the result". That commit would leave out every other change of the branch merged.
 */
function refuseConflict(feature: Verb | 'pull', what: Verb) {
  return (error: unknown): never => {
    if (!(error instanceof Errors.MergeConflictError)) throw error;
    const files = [...error.data.filepaths].sort().join(', ');
    throw new NotImplementedError(
      `git.${feature}.conflict`,
      `the ${what} was not started and your files are as they were: rifty cannot stop at a conflict. Conflicts: ${files}`,
    );
  };
}
