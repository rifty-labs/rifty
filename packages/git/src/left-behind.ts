import { NotImplementedError } from '@riftydev/io';
import git, { type CommitObject } from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { type ReadCommit, apart, leftBehind } from './only-in.ts';
import { type RefValue, readRefs } from './refs.ts';
import { gitdirOf } from './switch-tree.ts';

export interface History {
  readonly fs: GitFs;
  readonly dir: string;
  readonly refs: ReadonlyMap<string, RefValue>;
  readonly cache: { commits?: Map<string, CommitObject> };
}

/** Commits reachable from `from` and neither from `to` nor from any ref, newest first. */
export async function commitsLeftBehind(
  { fs, dir }: { fs: GitFs; dir: string },
  from: string,
  to: string,
): Promise<{ oid: string; subject: string }[]> {
  // One parse of each pack.
  const refs = await readRefs({ fs, dir });
  const repo: History = { fs, dir, refs, cache: {} };
  const held = [to];
  for (const { oid } of refs.values()) {
    const commit = await commitUnder(repo, oid);
    if (commit) held.push(commit);
  }
  const list = await leftBehind(from, held, await reader(repo));
  return list.map((oid) => ({ oid, subject: subjectOf(repo.cache.commits?.get(oid)?.message) }));
}

/** The commit `oid` is or, if it is a tag, stands for. */
export async function commitUnder(repo: History, oid: string): Promise<string | undefined> {
  const { fs, dir, cache } = repo;
  if (cache.commits?.has(oid)) return oid;
  const { type, object } = await git.readObject({ fs, dir, cache, oid });
  if (type === 'tag') return commitUnder(repo, (object as { object: string }).object);
  if (type !== 'commit') return undefined;
  cache.commits ??= new Map();
  cache.commits.set(oid, object as CommitObject);
  return oid;
}

/** Commits whose parents were not fetched: git reads them as having none. */
export async function shallowOf({ fs, dir }: { fs: GitFs; dir: string }): Promise<string> {
  const path = `${await gitdirOf(fs, dir)}/shallow`;
  const text = String((await fs.promises.readFile(path, 'utf8').catch(absentOnProbe)) || '');
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    // git prints a control character as `?`.
    if (!/^[0-9a-f]{40}/i.test(line))
      throw new Error(`bad shallow line: ${line.replace(/\r/g, '?')}`);
  }
  return text.toLowerCase();
}

/** How many commits only `one` has, and how many only `other`. */
export const aheadBehind = async (repo: History, one: string, other: string) =>
  apart(one, other, await reader(repo));

/** Parsed once for all branches a list compares. */
export async function commitOf(repo: History, oid: string): Promise<CommitObject> {
  const { fs, dir, cache } = repo;
  cache.commits ??= new Map();
  const known = cache.commits.get(oid);
  if (known) return known;
  const { commit } = await git.readCommit({ fs, dir, cache, oid });
  cache.commits.set(oid, commit);
  return commit;
}

async function reader(repo: History): Promise<ReadCommit> {
  // By them git gives a commit other parents.
  const grafts = `${await gitdirOf(repo.fs, repo.dir)}/info/grafts`;
  const other =
    [...repo.refs.keys()].find((ref) => ref.startsWith('refs/replace/')) ??
    ((await repo.fs.promises.lstat(grafts).catch(absentOnProbe)) && 'info/grafts');
  if (other) throw new NotImplementedError('git.replace', `a history changed by ${other}`);
  const shallow = await shallowOf(repo);
  return async (oid, needed) => {
    try {
      const { committer, parent } = await commitOf(repo, oid);
      return { date: committer.timestamp, parents: shallow.includes(oid) ? [] : parent };
    } catch (error) {
      if (!needed && isGitNotFound(error)) return;
      throw error;
    }
  };
}

/** git's one-line form of a message: its first paragraph. */
export const subjectOf = (message = ''): string =>
  (message.trimStart().split(/\n[^\S\n]*\n/, 1)[0] as string)
    .split('\n')
    .map((line) => line.trimEnd())
    .join(' ')
    .trimEnd();
