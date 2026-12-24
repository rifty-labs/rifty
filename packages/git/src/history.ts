import git, { type CommitObject } from 'isomorphic-git';
import { FileSystem } from 'isomorphic-git/models';
import { isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { shallowOf } from './left-behind.ts';

export interface HistoryEntry {
  readonly oid: string;
  readonly commit: CommitObject;
}
export interface HistoryInput {
  readonly from: string;
  /** Leaves out this commit and all it reaches. */
  readonly not?: string | undefined;
  readonly depth?: number | undefined;
  /** Only commits that change this file or directory; '' is the root. */
  readonly path?: string | undefined;
}

/** Holds no file, so it counts as nothing at the path. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export async function history(
  repo: { fs: GitFs; dir: string },
  { from, not, depth = Number.POSITIVE_INFINITY, path }: HistoryInput,
): Promise<HistoryEntry[]> {
  // Wrapped once: isomorphic-git would do it for every object.
  const fs = new FileSystem(repo.fs) as unknown as GitFs;
  const at = { fs, dir: repo.dir, cache: {} };
  const shallow = new Set((await shallowOf(repo)).split('\n'));

  const commits = new Map<string, CommitObject>();
  const read = async (oid: string): Promise<CommitObject> => {
    const commit = commits.get(oid) ?? (await git.readCommit({ ...at, oid })).commit;
    commits.set(oid, commit);
    return commit;
  };
  const passOverMissing = (error: unknown): void => {
    if (!isGitNotFound(error)) throw error;
  };
  /** As far as known: none of a commit not read yet. */
  const parentsOf = (oid: string): readonly string[] =>
    shallow.has(oid) ? [] : (commits.get(oid)?.parent ?? []);

  const names = (path ?? '').split('/').filter((name) => name !== '' && name !== '.');
  const found = new Map<string, string | undefined>();
  /** What a tree has at `names`, from the name at `level` on: its id, of a file also the mode. */
  const lookUp = async (tree: string, level: number): Promise<string | undefined> => {
    if (tree === EMPTY_TREE) return undefined;
    if (level === names.length) return tree;
    const key = `${level} ${tree}`;
    if (found.has(key)) return found.get(key);
    const entries = (await git.readTree({ ...at, oid: tree })).tree;
    const entry = entries.find((each) => each.path === names[level]);
    let content: string | undefined;
    if (entry?.type === 'tree') content = await lookUp(entry.oid, level + 1);
    else if (entry && level === names.length - 1) content = `${entry.mode} ${entry.oid}`;
    found.set(key, content);
    return content;
  };
  const contentOf = async (oid: string) => lookUp((await read(oid)).tree, 0);

  /** Known to be reached from `not`, read or not. */
  const leftOut = new Set<string>();
  const leaveOut = (oids: readonly string[]): void => {
    const reached = [...oids];
    for (const oid of reached) {
      if (leftOut.has(oid)) continue;
      leftOut.add(oid);
      reached.push(...parentsOf(oid));
    }
  };

  /** Whether the commit changes the path, and the parents the history goes on through. */
  const simplify = async (oid: string): Promise<[changes: boolean, through: readonly string[]]> => {
    const parents = parentsOf(oid);
    if (path === undefined) return [true, parents];
    const own = await contentOf(oid);
    if (parents.length === 0) return [own !== undefined, parents];
    const inRange = parents.filter((parent) => !leftOut.has(parent) || parent === not);
    let changes = inRange.length > 0;
    for (const parent of parents) {
      const same = (await contentOf(parent)) === own;
      if (same && inRange.includes(parent)) return [false, [parent]];
      if (!same) changes = true;
    }
    return [changes, parents];
  };

  /** Oldest first; of equal dates, the latest to come first. */
  const candidates: { oid: string; date: number }[] = [];
  const seen = new Set<string>();
  const addCandidate = (oid: string): void => {
    const date = commits.get(oid)?.committer.timestamp;
    if (date === undefined || seen.has(oid)) return;
    seen.add(oid);
    let low = 0;
    let high = candidates.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((candidates[middle] as { date: number }).date < date) low = middle + 1;
      else high = middle;
    }
    candidates.splice(low, 0, { oid, date });
  };

  for (const end of not === undefined ? [from] : [not, from]) {
    await read(end);
    addCandidate(end);
  }
  if (not !== undefined) leaveOut([not]);

  const listed: HistoryEntry[] = [];
  // In a range, what is listed may turn out to be left out.
  while (not !== undefined || listed.length < depth) {
    const next = candidates.pop();
    if (!next) break;
    const { oid } = next;
    const isOut = leftOut.has(oid);
    const [changes, through] = isOut ? [false, parentsOf(oid)] : await simplify(oid);
    if (changes) listed.push({ oid, commit: await read(oid) });
    for (const parent of through) {
      await (isOut ? read(parent).catch(passOverMissing) : read(parent));
      addCandidate(parent);
    }
    if (isOut) leaveOut([...through, ...through.flatMap(parentsOf)]);
  }
  // Parents that `simplify` dropped, of commits left out later; the loop visits what it adds.
  for (const oid of leftOut) {
    await read(oid).catch(passOverMissing);
    for (const parent of parentsOf(oid)) leftOut.add(parent);
  }
  return listed.filter(({ oid }) => !leftOut.has(oid)).slice(0, depth);
}
