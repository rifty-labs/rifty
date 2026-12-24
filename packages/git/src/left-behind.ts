import git, { type CommitObject } from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { readRefs } from './refs.ts';
import { gitdirOf } from './switch-tree.ts';

interface Seen {
  readonly oid: string;
  readonly commit: CommitObject;
  /** Reachable from `to` or a ref. */
  held: boolean;
}

/** git's `SLOP`: held commits read past the last loose one, for dates that run backwards. */
const SLOP = 5;

/** Commits reachable from `from` and neither from `to` nor from any ref, newest first. */
export async function commitsLeftBehind(
  { fs, dir }: { fs: GitFs; dir: string },
  from: string,
  to: string,
): Promise<{ oid: string; subject: string }[]> {
  // One parse of each pack.
  const repo = { fs, dir, cache: {} };
  const held = [to];
  for (const { oid: named } of (await readRefs(repo)).values()) {
    let oid = named;
    let object = await git.readObject({ ...repo, oid });
    while (object.type === 'tag') {
      oid = (object.object as { object: string }).object;
      object = await git.readObject({ ...repo, oid });
    }
    if (object.type === 'commit') held.push(oid);
  }
  return commitsOnlyIn(repo, from, held);
}

/** Commits whose parents were not fetched: git reads them as having none. */
export async function shallowOf({ fs, dir }: { fs: GitFs; dir: string }): Promise<string> {
  const path = `${await gitdirOf(fs, dir)}/shallow`;
  return String((await fs.promises.readFile(path, 'utf8').catch(absentOnProbe)) || '');
}

/**
 * Commits reachable from `from` and from none of `others`, newest first. As in git's `limit_list`
 * the walk goes by commit date and stops a little below the oldest commit found, so it does not
 * read the whole history.
 */
export async function commitsOnlyIn(
  repo: { fs: GitFs; dir: string; cache: { commits?: Map<string, CommitObject> } },
  from: string,
  others: readonly string[],
): Promise<{ oid: string; subject: string }[]> {
  const shallow = await shallowOf(repo);
  // Parsed once for all branches a list compares.
  repo.cache.commits ??= new Map();
  const { commits } = repo.cache;
  const seen = new Map<string, Seen>();
  const queue: Seen[] = [];
  const parentsOf = ({ oid, commit }: Seen) => (shallow.includes(oid) ? [] : commit.parent);
  /** What a held commit reaches is held, also where the walk has been already. */
  const hold = (first: Seen): void => {
    const stack = [first];
    for (let at = stack.pop(); at; at = stack.pop()) {
      if (at.held) continue;
      at.held = true;
      for (const parent of parentsOf(at)) {
        const next = seen.get(parent);
        if (next) stack.push(next);
      }
    }
  };
  const visit = async (oid: string, held: boolean): Promise<void> => {
    let at = seen.get(oid);
    if (!at) {
      const commit = commits.get(oid) ?? (await git.readCommit({ ...repo, oid })).commit;
      commits.set(oid, commit);
      at = { oid, commit, held: false };
      seen.set(oid, at);
      const date = dateOf(at);
      const older = queue.findIndex((other) => dateOf(other) < date);
      queue.splice(older < 0 ? queue.length : older, 0, at);
    }
    if (held) hold(at);
  };
  for (const oid of others) await visit(oid, true);
  await visit(from, false);
  const loose: Seen[] = [];
  let slop = SLOP;
  for (let at = queue.shift(); at && slop > 0; at = queue.shift()) {
    for (const parent of parentsOf(at)) {
      await visit(parent, at.held).catch((error: unknown) => {
        // git passes over a lost commit of a branch.
        if (!at?.held || !isGitNotFound(error)) throw error;
      });
    }
    if (!at.held) loose.push(at);
    const last = loose.at(-1);
    const next = queue[0];
    const open = next && last && dateOf(next) >= dateOf(last);
    slop = open || queue.some((other) => !other.held) ? SLOP : slop - 1;
  }
  return loose
    .filter(({ held }) => !held)
    .map(({ oid, commit }) => ({ oid, subject: subjectOf(commit.message) }));
}

/** git's one-line form of a message: its first paragraph. */
export const subjectOf = (message = ''): string =>
  (message.trimStart().split(/\n[^\S\n]*\n/, 1)[0] as string)
    .split('\n')
    .map((line) => line.trimEnd())
    .join(' ')
    .trimEnd();

const dateOf = ({ commit }: Seen): number => commit.committer.timestamp;
