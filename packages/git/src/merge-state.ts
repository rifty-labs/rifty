import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import { MergeStoppedError } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './repo-config.ts';
import { unmergedPaths } from './reset-index.ts';

type Repo = { fs: GitFs; dir: string };
type Start = 'merge' | 'pull' | 'cherry-pick';
export interface PendingOperation {
  kind: 'merge' | 'cherry-pick';
  head: 'MERGE_HEAD' | 'CHERRY_PICK_HEAD';
  oid: string;
}

/** Pseudorefs are files here. A branch with the same name is not an operation. */
export async function pendingOperation(
  { fs, dir }: Repo,
  verb: Start | 'commit' | 'checkout' | 'switch',
): Promise<PendingOperation | undefined> {
  const gitdir = await gitdirOf(fs, dir);
  const io = fs.promises;
  const at = (name: string) => joinPath(gitdir, name);
  const exists = (name: string) => io.lstat(at(name)).catch(absentOnProbe);
  const refuse = (reason: string) => new NotImplementedError(`git.${verb}.${reason}`);
  if (await exists('MERGE_AUTOSTASH')) throw refuse('autostash');
  const merge = await exists('MERGE_HEAD');
  const pick = await exists('CHERRY_PICK_HEAD');
  const file = merge || pick;
  // A row of reverts goes on after a commit or a checkout.
  if ((file || verb === 'switch') && (await exists('sequencer'))) throw refuse('sequencer');
  if (!file) return;
  if (merge && pick) throw refuse('state');
  const head = merge ? 'MERGE_HEAD' : 'CHERRY_PICK_HEAD';
  if (!file.isFile()) throw refuse('state');
  const oid = String(await io.readFile(at(head), 'utf8')).replace(/\n$/, '');
  if (merge && oid.includes('\n')) throw refuse('octopus');
  if (!/^[a-f0-9]{40}$/.test(oid)) throw refuse('state');
  return { kind: merge ? 'merge' : 'cherry-pick', head, oid };
}

const STATE = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'MERGE_RR',
  'MERGE_MSG',
  'MERGE_MODE',
  'SQUASH_MSG',
  'AUTO_MERGE',
];

/**
 * A commit, a reset of every path, a stash and a checkout of a branch end what was in progress, else
 * the next commit gets a parent of a merge that is gone. Edits in MERGE_AUTOSTASH keep it all.
 */
export async function clearOperation({ fs, dir }: Repo): Promise<void> {
  const gitdir = await gitdirOf(fs, dir);
  const io = fs.promises;
  if (await io.lstat(joinPath(gitdir, 'MERGE_AUTOSTASH')).catch(absentOnProbe)) return;
  for (const name of STATE) await io.unlink(joinPath(gitdir, name)).catch(absentOnProbe);
  // A row of picks or reverts is over with its last step.
  const row = joinPath(gitdir, 'sequencer');
  const todo = joinPath(row, 'todo');
  // lstat first: a failed read would hide that the commit is made.
  if (!(await io.lstat(todo).catch(absentOnProbe))) return;
  const steps = String(await io.readFile(todo, 'utf8')).match(/^[^#\n]/gm) ?? [];
  if (steps.length > 1) return;
  for (const name of await io.readdir(row)) await io.unlink(joinPath(row, name));
  await io.rmdir(row);
}

/** What a checkout of a branch says it cancels. */
export async function cancelledBy({
  fs,
  dir,
}: Repo): Promise<'cherry picking' | 'revert' | undefined> {
  const gitdir = await gitdirOf(fs, dir);
  const has = (name: string) => fs.promises.lstat(joinPath(gitdir, name)).catch(absentOnProbe);
  if (await has('CHERRY_PICK_HEAD')) return 'cherry picking';
  return (await has('REVERT_HEAD')) ? 'revert' : undefined;
}

export async function assertNoSoftReset({ fs, dir }: Repo): Promise<void> {
  const merging = await fs.promises
    .lstat(joinPath(await gitdirOf(fs, dir), 'MERGE_HEAD'))
    .catch(absentOnProbe);
  if (merging || (await unmergedPaths(fs, dir)).length)
    throw new Error('Cannot do a soft reset in the middle of a merge.');
}

/** Check before even a no-op merge. Pull checks the index and MERGE_HEAD before fetch. */
export async function assertCanStart(repo: Repo, verb: Start) {
  const state = await pendingOperation(repo, verb);
  if ((await unmergedPaths(repo.fs, repo.dir)).length) {
    const action = { merge: 'Merging', pull: 'Pulling', 'cherry-pick': 'Cherry-picking' }[verb];
    const end =
      verb === 'cherry-pick' ? 'cherry-pick failed' : 'Exiting because of an unresolved conflict.';
    throw new MergeStoppedError(
      'operation',
      `error: ${action} is not possible because you have unmerged files.
hint: Fix them up in the work tree, and then use 'git add/rm <file>'
hint: as appropriate to mark resolution and make a commit.
fatal: ${end}`,
    );
  }
  if (!state || verb === 'cherry-pick') return state;
  const why = `You have not concluded your ${state.kind} (${state.head} exists).`;
  if (verb === 'merge')
    throw new MergeStoppedError(
      'operation',
      `fatal: ${why}
Please, commit your changes before you merge.`,
    );
  if (state.kind === 'merge')
    throw new MergeStoppedError(
      'operation',
      `error: ${why}
hint: Please, commit your changes before merging.
fatal: Exiting because of unfinished merge.`,
    );
}
