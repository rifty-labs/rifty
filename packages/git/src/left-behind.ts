import { NotImplementedError } from '@riftydev/io';
import git, { type CommitObject } from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { type ReadCommit, apart, leftBehind } from './only-in.ts';
import { type RefValue, looseRefs, readRefs } from './refs.ts';
import { gitdirOf } from './switch-tree.ts';

interface Changes {
  readonly shallow: ReadonlySet<string>;
  readonly replaced: ReadonlySet<string>;
}
export interface History {
  readonly fs: GitFs;
  readonly dir: string;
  readonly refs: ReadonlyMap<string, RefValue>;
  readonly cache: { commits?: Map<string, CommitObject>; changes?: Promise<Changes> };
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
  const list = await leftBehind(from, held, reader(repo));
  return list.map((oid) => ({ oid, subject: subjectOf(repo.cache.commits?.get(oid)?.message) }));
}

/** The commit `oid` is or, if it is a tag, stands for. */
export async function commitUnder(repo: History, oid: string): Promise<string | undefined> {
  const { fs, dir, cache } = repo;
  await changesFor(repo, oid);
  if (cache.commits?.has(oid)) return oid;
  const { type, object } = await git.readObject({ fs, dir, cache, oid });
  if (type === 'tag') return commitUnder(repo, (object as { object: string }).object);
  if (type !== 'commit') return undefined;
  cache.commits ??= new Map();
  cache.commits.set(oid, object as CommitObject);
  return oid;
}

const linesOf = (text: string): string[] => (text ? text.replace(/\n$/, '').split('\n') : []);

/** Commits whose parents were not fetched, one a line: git reads them as having none. */
export async function shallowOf({ fs, dir }: { fs: GitFs; dir: string }): Promise<string> {
  const path = `${await gitdirOf(fs, dir)}/shallow`;
  return String((await fs.promises.readFile(path, 'utf8').catch(absentOnProbe)) || '');
}

const refuse = (name: string): never => {
  throw new NotImplementedError('git.history', `what .git/${name} makes of it`);
};

/**
 * What the repository changes in the history its commits tell: those without parents, and those git
 * reads another commit for. In a form rifty may read otherwise it is refused: a wrong history loses
 * a branch.
 */
async function changesOf(repo: Pick<History, 'fs' | 'dir'>): Promise<Changes> {
  const io = repo.fs.promises;
  const gitdir = await gitdirOf(repo.fs, repo.dir);
  for (const name of ['commondir', 'info/grafts']) {
    if (await io.lstat(`${gitdir}/${name}`).catch(absentOnProbe)) refuse(name);
  }
  const packed = linesOf(
    String((await io.readFile(`${gitdir}/packed-refs`, 'utf8').catch(absentOnProbe)) || ''),
  );
  if (!packed.every((line) => /^(#.*|[0-9a-f]{40} refs\/.+|\^[0-9a-f]{40})$/.test(line)))
    refuse('packed-refs');
  const shallow = linesOf(await shallowOf(repo));
  if (!shallow.every((line) => /^[0-9a-f]{40}$/.test(line))) refuse('shallow');
  const names = [
    ...(await looseRefs(repo.fs, gitdir, 'refs/replace')),
    ...packed.map((line) => line.slice(41)).filter((ref) => ref.startsWith('refs/replace/')),
  ];
  return {
    shallow: new Set(shallow),
    // At any depth: git goes by the last part.
    replaced: new Set(names.map((ref) => ref.slice(ref.lastIndexOf('/') + 1).toLowerCase())),
  };
}

/** Refused, if git reads another object for `oid`. */
export async function changesFor(
  repo: Pick<History, 'fs' | 'dir' | 'cache'>,
  oid: string,
): Promise<Changes> {
  repo.cache.changes ??= changesOf(repo);
  const changes = await repo.cache.changes;
  if (changes.replaced.has(oid)) refuse(`refs/replace/${oid}`);
  return changes;
}

/** How many commits only `one` has, and how many only `other`. */
export const aheadBehind = async (repo: History, one: string, other: string) =>
  apart(one, other, reader(repo));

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

function reader(repo: History): ReadCommit {
  return async (oid, needed) => {
    const { shallow } = await changesFor(repo, oid);
    try {
      const { committer, parent } = await commitOf(repo, oid);
      return { date: committer.timestamp, parents: shallow.has(oid) ? [] : parent };
    } catch (error) {
      if (!needed && isGitNotFound(error)) return;
      throw error;
    }
  };
}

/**
 * Those of `tips` that are `oid` or have it behind them, in one walk. It ends
 * when nothing is left to visit but commits behind `oid`. Dates only order it, so wrong ones do not
 * change the answer.
 */
export async function tipsWith(
  repo: History,
  oid: string,
  tips: readonly string[],
): Promise<ReadonlySet<string>> {
  const read = reader(repo);
  /** Seen from a tip (`false`) or behind `oid` (`true`). */
  const seen = new Map<string, boolean>();
  const children = new Map<string, string[]>();
  const queue: { oid: string; date: number; parents: readonly string[] }[] = [];
  const visit = async (at: string, behind: boolean): Promise<void> => {
    const was = seen.get(at);
    if (was === behind || was) return;
    seen.set(at, behind);
    const commit = await read(at, true);
    if (!commit) return;
    const older = queue.findIndex((other) => other.date < commit.date);
    queue.splice(older < 0 ? queue.length : older, 0, { oid: at, ...commit });
  };
  await visit(oid, true);
  for (const tip of tips) await visit(tip, false);
  // What stands between a tip and `oid` is not behind `oid`.
  while (queue.some((at) => !seen.get(at.oid))) {
    const at = queue.shift();
    for (const parent of at?.parents ?? []) {
      children.set(parent, [...(children.get(parent) ?? []), at?.oid as string]);
      await visit(parent, seen.get(at?.oid as string) as boolean);
    }
  }
  const having = new Set([oid]);
  for (const at of having) for (const child of children.get(at) ?? []) having.add(child);
  return having;
}

/** git's one-line form of a message: its first paragraph. */
export const subjectOf = (message = ''): string =>
  (message.trimStart().split(/\n[^\S\n]*\n/, 1)[0] as string)
    .split('\n')
    .map((line) => line.trimEnd())
    .join(' ')
    .trimEnd();
