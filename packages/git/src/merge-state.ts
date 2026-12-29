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
  if (await exists('sequencer')) throw refuse('sequencer');
  const merge = await exists('MERGE_HEAD');
  const pick = await exists('CHERRY_PICK_HEAD');
  const file = merge || pick;
  if (!file) return;
  if (merge && pick) throw refuse('state');
  const head = merge ? 'MERGE_HEAD' : 'CHERRY_PICK_HEAD';
  if (!file.isFile()) throw refuse('state');
  const oid = String(await io.readFile(at(head), 'utf8')).replace(/\n$/, '');
  if (merge && oid.includes('\n')) throw refuse('octopus');
  if (!/^[a-f0-9]{40}$/.test(oid)) throw refuse('state');
  return { kind: merge ? 'merge' : 'cherry-pick', head, oid };
}

export async function clearOperation({ fs, dir }: Repo, state: PendingOperation) {
  const gitdir = await gitdirOf(fs, dir);
  const files = ['MERGE_MSG', 'AUTO_MERGE', state.head];
  if (state.kind === 'merge') files.push('MERGE_MODE');
  for (const name of files) await fs.promises.unlink(joinPath(gitdir, name)).catch(absentOnProbe);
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
