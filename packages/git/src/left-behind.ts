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
  readonly cache: { commits?: Map<string, CommitObject>; shallow?: Promise<string> };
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
  const read = await reader(repo);
  const held = [to];
  for (const { oid } of refs.values()) {
    const commit = await commitUnder(repo, oid);
    if (commit) held.push(commit);
  }
  const list = await leftBehind(from, held, read);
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

const linesOf = (text: string): string[] => (text ? text.replace(/\n$/, '').split('\n') : []);

/**
 * Commits whose parents were not fetched, one a line: git reads them as having none. A history that
 * something else in the repository may change is refused: a wrong one loses a branch.
 */
export async function shallowOf({ fs, dir }: { fs: GitFs; dir: string }): Promise<string> {
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  const read = async (name: string): Promise<string> =>
    String((await io.readFile(`${gitdir}/${name}`, 'utf8').catch(absentOnProbe)) || '');
  const refuse = (name: string): never => {
    throw new NotImplementedError('git.history', `what .git/${name} makes of it`);
  };
  for (const name of ['commondir', 'info/grafts']) {
    if (await io.lstat(`${gitdir}/${name}`).catch(absentOnProbe)) refuse(name);
  }
  const packed = linesOf(await read('packed-refs'));
  const replaced = await io.readdir(`${gitdir}/refs/replace`).catch(absentOnProbe);
  if ((replaced && replaced.length > 0) || packed.some((line) => line.includes(' refs/replace/')))
    refuse('refs/replace');
  if (!packed.every((line) => /^(#.*|[0-9a-f]{40} refs\/.+|\^[0-9a-f]{40})$/.test(line)))
    refuse('packed-refs');
  const shallow = await read('shallow');
  if (!linesOf(shallow).every((line) => /^[0-9a-f]{40}$/.test(line))) refuse('shallow');
  return shallow;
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
  repo.cache.shallow ??= shallowOf(repo);
  const shallow = await repo.cache.shallow;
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
