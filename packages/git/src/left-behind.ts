import git, { type CommitObject } from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { onlyIn } from './only-in.ts';
import { readRefs } from './refs.ts';
import { gitdirOf } from './switch-tree.ts';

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

/** Commits reachable from `from` and from none of `others`, newest first. */
export async function commitsOnlyIn(
  repo: { fs: GitFs; dir: string; cache: { commits?: Map<string, CommitObject> } },
  from: string,
  others: readonly string[],
): Promise<{ oid: string; subject: string }[]> {
  const shallow = await shallowOf(repo);
  // Parsed once for all branches a list compares.
  repo.cache.commits ??= new Map();
  const { commits } = repo.cache;
  const list = await onlyIn(from, others, async (oid, mayBeLost) => {
    let commit = commits.get(oid);
    if (!commit) {
      try {
        ({ commit } = await git.readCommit({ ...repo, oid }));
      } catch (error) {
        // git passes over a lost commit of a branch.
        if (mayBeLost && isGitNotFound(error)) return;
        throw error;
      }
      commits.set(oid, commit);
    }
    return {
      date: commit.committer.timestamp,
      parents: shallow.includes(oid) ? [] : commit.parent,
    };
  });
  return list.map((oid) => ({ oid, subject: subjectOf(commits.get(oid)?.message) }));
}

/** git's one-line form of a message: its first paragraph. */
export const subjectOf = (message = ''): string =>
  (message.trimStart().split(/\n[^\S\n]*\n/, 1)[0] as string)
    .split('\n')
    .map((line) => line.trimEnd())
    .join(' ')
    .trimEnd();
