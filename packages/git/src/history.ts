import { NotImplementedError } from '@riftydev/io';
import git, { type TreeEntry } from 'isomorphic-git';
import { FileSystem } from 'isomorphic-git/models';
import { LostHistoryError, LostTipError, NotCommitError, isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { mergeBases } from './merge-base.ts';
import { shallowCommits } from './shallow.ts';
import type { logChanges } from './staged-names.ts';
import { type StoredCommit, readStoredCommit } from './stored-commit.ts';
import type { BracketPath, ChangedName } from './types.ts';

export interface HistoryEntry {
  readonly oid: string;
  readonly commit: StoredCommit;
  /** The parents it names, where the fetch ended: `commit` has none. */
  readonly unfetched?: string[];
  /** The history came to it from the left of `a...b`. */
  readonly left?: boolean;
  readonly changes?: ChangedName[];
}
/** Where the history starts, in the order typed. */
export interface Tip {
  readonly oid: string;
  /** Leaves out this commit and all it reaches. */
  readonly not?: boolean;
  /** The left of `a...b`. */
  readonly left?: boolean;
}
export interface HistoryInput {
  readonly tips: readonly Tip[];
  readonly depth?: number | undefined;
  /** Commits passed over before the first listed. */
  readonly skip?: number | undefined;
  /** Only commits that change one of these files or directories; '' is the root, `a/` no file. */
  readonly paths?: readonly (string | BracketPath)[] | undefined;
  /** Goes on through the first parent of a merge only; what a tip leaves out is all it reaches. */
  readonly firstParent?: boolean | undefined;
  /** Merges only, or none. */
  readonly merges?: boolean | undefined;
  readonly select?: ReturnType<typeof logChanges> | undefined;
}

/** The tips in git's words: `main`, `v1..main`, `side...main`, `^v1`. */
export async function parseTips(
  repo: { fs: GitFs; dir: string },
  words: readonly string[],
  commitOf: (rev: string) => Promise<string>,
): Promise<Tip[]> {
  const tips: Tip[] = [];
  const add = async (named: Promise<string>, not = false): Promise<void> => {
    // A file or a tree has no history.
    const oid = await named.catch((error: unknown) => {
      if (!(error instanceof NotCommitError)) throw error;
    });
    if (oid !== undefined) tips.push({ oid, not });
  };
  const end = (rev: string, word: string): Promise<string> =>
    commitOf(rev || 'HEAD').catch((error: unknown) => {
      if (!(error instanceof LostTipError)) throw error;
      const form = word.includes('...') ? 'symmetric difference expression' : 'revision range';
      throw new Error(`Invalid ${form} ${word}`);
    });
  for (const word of words) {
    const [, left = '', dots, right = ''] = /^(.*?)(\.{2,3})(.*)$/.exec(word) ?? [];
    if (dots === '...') {
      const [one, two] = [await end(left, word), await end(right, word)];
      for (const oid of await mergeBases(repo, one, two)) tips.push({ oid, not: true });
      tips.push({ oid: one, left: true }, { oid: two });
    } else if (dots === '..') {
      await add(end(left, word), true);
      await add(end(right, word));
    } else if (word.startsWith('^')) await add(commitOf(word.slice(1)), true);
    else await add(commitOf(word));
  }
  return tips;
}

/** Holds no file, so it counts as nothing at the path. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export interface Path {
  /** None: the root. */
  readonly names: readonly string[];
  readonly directory: boolean;
  readonly level?: number;
  readonly pattern?: RegExp;
}
export function pathOf(given: string | BracketPath): Path {
  const { path, ...brackets } = typeof given === 'string' ? { path: given } : given;
  const names = path.split('/').filter((name) => name !== '' && name !== '.');
  return { names, directory: path.endsWith('/'), ...brackets };
}

export async function history(
  repo: { fs: GitFs; dir: string },
  input: HistoryInput,
): Promise<HistoryEntry[]> {
  const { tips, depth = Number.POSITIVE_INFINITY, skip = 0, firstParent, merges } = input;
  const nots = new Set(tips.filter(({ not }) => not).map(({ oid }) => oid));
  // Wrapped once: isomorphic-git would do it for every object.
  const fs = new FileSystem(repo.fs) as unknown as GitFs;
  const at = { fs, dir: repo.dir, cache: {} };
  const shallow = await shallowCommits(repo);

  const commits = new Map<string, StoredCommit>();
  const unfetched = new Map<string, string[]>();
  const readCommit = async (oid: string): Promise<StoredCommit> => {
    const { commit } = await readStoredCommit(at, oid);
    if (!shallow.has(oid)) return commit;
    unfetched.set(oid, commit.parent);
    return { ...commit, parent: [] };
  };
  const read = async (oid: string): Promise<StoredCommit> => {
    const commit = commits.get(oid) ?? (await readCommit(oid));
    commits.set(oid, commit);
    return commit;
  };
  const passOverMissing = (error: unknown): void => {
    if (!isGitNotFound(error)) throw error;
  };
  /** As far as known: none of a commit not read yet. */
  const parentsOf = (oid: string): readonly string[] => commits.get(oid)?.parent ?? [];

  const paths = (input.paths ?? []).map(pathOf);
  const found = new Map<string, string | undefined>();
  /** What a tree has at `names`, from the name at `level` on: its id, of a file also the mode. */
  const lookUp = async (tree: string, path: Path, level = 0): Promise<string | undefined> => {
    const { names, directory } = path;
    if (tree === EMPTY_TREE) return undefined;
    if (level === names.length) return tree;
    // --follow probes a changing path outside the static pathspecs.
    const key = `${level} ${tree} ${paths.length ? paths.indexOf(path) : names.join('/')}`;
    if (found.has(key)) return found.get(key);
    const entries = (await git.readTree({ ...at, oid: tree })).tree;
    const entry = entries.find((each) => each.path === names[level]);
    const last = level === names.length - 1;
    const fits = (each: TreeEntry): boolean =>
      each !== entry && (each.type === 'tree') !== last && path.pattern?.test(each.path) === true;
    const other = level === path.level ? entries.find(fits) : undefined;
    if (other)
      throw new NotImplementedError(
        'git.log.glob-pathspec',
        `${names.join('/')} is also ${other.path}`,
      );
    let content: string | undefined;
    if (entry?.type === 'tree') content = await lookUp(entry.oid, path, level + 1);
    else if (entry && last && (!directory || entry.type === 'commit'))
      content = `${entry.mode} ${entry.oid}`;
    found.set(key, content);
    return content;
  };
  /** Empty where the commit has none of the paths. */
  const contentOf = async (oid: string): Promise<string> => {
    const { tree } = await read(oid);
    const each = await Promise.all(paths.map((path) => lookUp(tree, path)));
    return each.some((content) => content !== undefined) ? each.join('\n') : '';
  };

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

  const listed: HistoryEntry[] = [];
  const select = async (entry: HistoryEntry, into: HistoryEntry[]) => {
    if (!input.select || into.length < skip) {
      into.push(entry);
      return;
    }
    const [parent] = entry.commit.parent;
    if (parent && commits.get(parent)?.tree === entry.commit.tree) return;
    const changes = await input.select(entry.oid, entry.commit.parent, async (filepath) => {
      const path = pathOf(filepath);
      const old = parent ? (await read(parent)).tree : EMPTY_TREE;
      return [await lookUp(old, path), await lookUp(entry.commit.tree, path)];
    });
    if (changes.length) into.push({ ...entry, changes });
  };
  const asked = (entries: HistoryEntry[]) => entries.slice(skip, skip + depth);
  const readParent = async (oid: string, child: string): Promise<void> => {
    await read(oid).catch((error: unknown) => {
      passOverMissing(error);
      const why = paths.length > 0 ? 'path' : nots.size > 0 ? 'range' : 'walk';
      throw new LostHistoryError(oid, child, why, nots.size > 0 ? [] : asked(listed));
    });
  };

  /** Whether the commit changes the path, and the parents the history goes on through. */
  const simplify = async (oid: string): Promise<[changes: boolean, through: readonly string[]]> => {
    const parents = parentsOf(oid).slice(0, firstParent ? 1 : undefined);
    if (paths.length === 0) {
      for (const parent of parents) await readParent(parent, oid);
      return [true, parents];
    }
    const own = await contentOf(oid);
    if (parents.length === 0) return [own !== '', parents];
    const inRange = parents.filter((parent) => !leftOut.has(parent) || nots.has(parent));
    let changes = false;
    for (const parent of parents) {
      await readParent(parent, oid);
      const same = (await contentOf(parent)) === own;
      if (same && inRange.includes(parent)) return [false, [parent]];
      if (!same) changes = true;
    }
    return [changes, parents];
  };

  /** Oldest first; of equal dates, the latest to come first. */
  const candidates: { oid: string; date: number }[] = [];
  const seen = new Set<string>();
  const left = new Set(tips.filter((tip) => tip.left).map(({ oid }) => oid));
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

  for (const { oid } of tips) {
    await read(oid);
    addCandidate(oid);
  }
  leaveOut([...nots]);

  // In a range, what is listed may turn out to be left out.
  while (nots.size > 0 || listed.length < skip + depth) {
    const next = candidates.pop();
    if (!next) break;
    const { oid } = next;
    const isOut = leftOut.has(oid);
    const [changes, through] = isOut ? [false, parentsOf(oid)] : await simplify(oid);
    if (changes && (merges ?? parentsOf(oid).length > 1) === parentsOf(oid).length > 1) {
      const entry = { oid, commit: await read(oid), unfetched: unfetched.get(oid) };
      if (nots.size) listed.push(entry);
      else await select(entry, listed);
    }
    for (const parent of through) {
      if (left.has(oid)) left.add(parent);
      if (isOut) await read(parent).catch(passOverMissing);
      addCandidate(parent);
    }
    if (isOut) leaveOut([...through, ...through.flatMap(parentsOf)]);
  }
  // Parents that `simplify` dropped, of commits left out later; the loop visits what it adds.
  for (const oid of leftOut) {
    await read(oid).catch(passOverMissing);
    for (const parent of parentsOf(oid)) leftOut.add(parent);
  }
  const kept: HistoryEntry[] = nots.size ? [] : listed;
  if (nots.size)
    for (const entry of listed) {
      if (kept.length >= skip + depth) break;
      if (leftOut.has(entry.oid)) continue;
      await select(entry, kept);
    }
  // Known only now: with dates that run backwards a commit comes before its child.
  return asked(kept).map((entry) => ({ ...entry, left: left.has(entry.oid) }));
}
