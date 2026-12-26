/** The best common ancestors of two commits, as `git merge-base --all` has them. */
import { NotImplementedError } from '@riftydev/io';
import git from 'isomorphic-git';
import type { GitFs } from './fs-adapter.ts';
import { shallowCommits } from './shallow.ts';

interface Commit {
  readonly id: string;
  readonly time: number;
  readonly parents: readonly string[];
  /** The starts of the walk it is an ancestor of, a bit each. */
  from: bigint;
  /** Its parents are in the walk. */
  passed: boolean;
}

export async function mergeBases(
  { fs, dir }: { fs: GitFs; dir: string },
  one: string,
  two: string,
): Promise<string[]> {
  const cache = {};
  const shallow = await shallowCommits({ fs, dir });
  const read = async (id: string): Promise<Commit> => {
    const { commit } = await git.readCommit({ fs, dir, cache, oid: id });
    const parents = shallow.has(id) ? [] : commit.parent;
    return { id, time: commit.committer.timestamp, parents, from: 0n, passed: false };
  };

  const seen = [...(await walk([one, two], read)).values()];
  const common = seen.filter(({ from }) => from === 3n);
  const behind = new Set(common.flatMap(({ passed, parents }) => (passed ? parents : [])));
  const bases = common.filter(({ id }) => !behind.has(id)).sort((a, b) => b.time - a.time);
  const ids = bases.map(({ id }) => id);
  if (ids.length < 2) return ids;
  // By wrong clocks one may be behind another, by a way the first walk had no need to go.
  const again = await walk(ids, read);
  return ids.filter((id, k) => again.get(id)?.from === 1n << BigInt(k));
}

/**
 * Newest first, until all that is ahead is behind every start: nothing further is a best one, and
 * none of it leads back to a start. What a commit is behind of is right whatever the clocks say, as
 * it is told to all its ancestors met before. Answers in the order it came to the commits, which is
 * git's for those of one second.
 */
async function walk(
  starts: readonly string[],
  read: (id: string) => Promise<Commit>,
): Promise<Map<string, Commit>> {
  const commits = new Map<string, Commit>();
  const every = (1n << BigInt(starts.length)) - 1n;
  // The next one is at the end.
  const ahead: Commit[] = [];
  const reach = async (id: string, from: bigint): Promise<void> => {
    const commit = commits.get(id) ?? (await read(id));
    if ((commit.from | from) === commit.from) return;
    commits.set(id, commit);
    if (!ahead.includes(commit)) {
      const at = ahead.findIndex(({ time }) => time >= commit.time);
      ahead.splice(at < 0 ? ahead.length : at, 0, commit);
    }
    const told = [commit];
    for (let next = told.pop(); next; next = told.pop()) {
      if ((next.from | from) === next.from) continue;
      next.from |= from;
      if (next.passed) for (const parent of next.parents) told.push(commits.get(parent) as Commit);
    }
  };
  const come = (commit: Commit): void => {
    commits.delete(commit.id);
    commits.set(commit.id, commit);
  };

  for (const [k, id] of starts.entries()) await reach(id, 1n << BigInt(k));
  while (ahead.some(({ from }) => from !== every)) {
    const commit = ahead.pop() as Commit;
    come(commit);
    for (const parent of commit.parents) await reach(parent, commit.from);
    commit.passed = true;
  }
  ahead.reverse().forEach(come);
  return commits;
}

/** What `git diff a...b` starts from; of several git takes one and warns. */
export async function onlyMergeBase(
  repo: { fs: GitFs; dir: string },
  one: string,
  two: string,
  typed: string,
): Promise<string> {
  const [base, other] = await mergeBases(repo, one, two);
  if (base === undefined) throw new Error(`${typed}: no merge base`);
  if (other !== undefined) throw new NotImplementedError('git.diff.merge-bases', typed);
  return base;
}
