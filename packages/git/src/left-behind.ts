import git, { type CommitObject } from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { type ReadCommit, apart, leftBehind } from './only-in.ts';
import { readRefs } from './refs.ts';
import { gitdirOf } from './switch-tree.ts';

interface History {
  readonly fs: GitFs;
  readonly dir: string;
  readonly cache: { commits?: Map<string, CommitObject> };
}

/** Commits reachable from `from` and neither from `to` nor from any ref, newest first. */
export async function commitsLeftBehind(
  { fs, dir }: { fs: GitFs; dir: string },
  from: string,
  to: string,
): Promise<{ oid: string; subject: string }[]> {
  // One parse of each pack.
  const repo: History = { fs, dir, cache: {} };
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
  const list = await leftBehind(from, held, await reader(repo));
  return list.map((oid) => ({ oid, subject: subjectOf(repo.cache.commits?.get(oid)?.message) }));
}

/** Commits whose parents were not fetched: git reads them as having none. */
export async function shallowOf({ fs, dir }: { fs: GitFs; dir: string }): Promise<string> {
  const path = `${await gitdirOf(fs, dir)}/shallow`;
  return String((await fs.promises.readFile(path, 'utf8').catch(absentOnProbe)) || '');
}

/** How many commits only `one` has, and how many only `other`. */
export const aheadBehind = async (repo: History, one: string, other: string) =>
  apart(one, other, await reader(repo));

async function reader(repo: History): Promise<ReadCommit> {
  const shallow = await shallowOf(repo);
  // Parsed once for all branches a list compares.
  repo.cache.commits ??= new Map();
  const { commits } = repo.cache;
  return async (oid, needed) => {
    let commit = commits.get(oid);
    if (!commit) {
      try {
        ({ commit } = await git.readCommit({ ...repo, oid }));
      } catch (error) {
        if (!needed && isGitNotFound(error)) return;
        throw error;
      }
      commits.set(oid, commit);
    }
    return {
      date: commit.committer.timestamp,
      parents: shallow.includes(oid) ? [] : commit.parent,
    };
  };
}

/** git's one-line form of a message: its first paragraph. */
export const subjectOf = (message = ''): string =>
  (message.trimStart().split(/\n[^\S\n]*\n/, 1)[0] as string)
    .split('\n')
    .map((line) => line.trimEnd())
    .join(' ')
    .trimEnd();
