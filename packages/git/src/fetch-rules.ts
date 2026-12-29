/**
 * Which refs a fetch moves, by git's reading of a remote's `fetch` lines. isomorphic-git brings only the
 * server's answer: its own reading differs where lines overlap, `HEAD` is mapped or a `^` line meets a
 * prune.
 */
import { NotImplementedError } from '@riftydev/io';
import git from 'isomorphic-git';
import { configBoolean } from './config-text.ts';
import { isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { mergeBases } from './merge-base.ts';
import { isRef } from './ref-name.ts';
import { readRefs, refsNamed } from './refs.ts';
import { fetchOf, getSettings, getSwitch, listRemotes } from './repo-config.ts';
import { mapRef, refspecOf } from './switch-ref.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

export interface Asked {
  /** None for an address: no line, no ref. */
  readonly remote: string | undefined;
  /** The branch to merge, or the one ref asked for. */
  readonly remoteRef?: string | undefined;
  /** The user named `remoteRef`; else the lines say which refs come. */
  readonly named?: boolean | undefined;
  readonly prune?: boolean | undefined;
}

interface Move {
  readonly source: string;
  /** None where isomorphic-git does not bring it. */
  readonly oid: string | undefined;
  /** What the ref here names now. */
  readonly old: string | undefined;
  readonly force: boolean;
}

export interface FetchMap {
  readonly moves: ReadonlyMap<string, Move>;
  /** `remoteRef` is one a `^` line takes out: nothing to merge. */
  readonly leftOut: boolean;
  /** Refs of a pattern whose source the server has no longer. */
  readonly stale: readonly string[];
  /** `refs/remotes/<remote>/HEAD`, as isomorphic-git writes it. */
  readonly head: readonly [ref: string, text: string] | undefined;
}

const isTag = (ref: string): boolean => ref.startsWith('refs/tags/');

/** A name of this side, as a `fetch` line may shorten it. */
const fullName = (kept: string): string => {
  if (kept === '' || kept.startsWith('refs/')) return kept;
  // git passes a pattern by.
  if (kept.includes('*')) return '';
  return /^(heads|tags|remotes)\//.test(kept) ? `refs/${kept}` : `refs/heads/${kept}`;
};

async function linesOf(repo: Repo, remote: string) {
  const { fs, dir } = repo;
  const isSet = (await listRemotes(fs, dir)).some((entry) => entry.remote === remote);
  // An address of the caller's, under a name the config has not.
  const lines = isSet ? await getSettings(fs, dir, `remote.${remote}.fetch`) : [fetchOf(remote)];
  return lines.map((line) => {
    const { branch, kept, not } = refspecOf(remote, line);
    // isomorphic-git tells of branches and tags alone. TODO(backlog: shell/git-fetch-other-forms)
    const isTold = !kept || /^refs\/(heads|tags)\//.test(branch);
    if (!isTold && [branch, kept].some((side) => /\*./.test(side)))
      throw new NotImplementedError('git.fetch.refspec', line);
    return { branch, kept: fullName(kept), not, force: line.startsWith('+') };
  });
}

/**
 * `there` and `listed` are of the server's one answer: the refs isomorphic-git brings, `HEAD` as
 * `ref: <name>` where it is one, and the names of all.
 */
export async function mapFetched(
  repo: Repo,
  { remote, remoteRef = 'HEAD', named, prune }: Asked,
  there: ReadonlyMap<string, string>,
  listed: ReadonlySet<string>,
): Promise<FetchMap> {
  const lines = remote === undefined ? [] : await linesOf(repo, remote);
  // For a ref the user named git reads no `^` line.
  const leftOut = (source: string) =>
    !named && lines.some(({ not, branch }) => not && mapRef(branch, branch, source) !== undefined);
  const refs = await readRefs(repo);

  const asked = refsNamed(there, remoteRef).slice(0, 1);
  const sources = named ? asked : [...listed];
  // git finds one ref by a short name too, and stops where the server has it not.
  const pairs = lines.flatMap(({ branch, kept, not, force }) => {
    if (not) return [];
    const typed = branch || 'HEAD';
    const source = typed.includes('*') ? typed : refsNamed(listed, typed)[0];
    if (!source && !named) throw new Error(`fatal: couldn't find remote ref ${typed}`);
    return source && kept ? [{ branch: source, kept, force }] : [];
  });
  const moves = new Map<string, Move>();
  for (const { branch, kept, force } of pairs) {
    for (const source of sources) {
      const ref = leftOut(source) ? undefined : mapRef(branch, kept, source);
      const value = there.get(source);
      const oid = value?.startsWith('ref: ') ? there.get(value.slice('ref: '.length)) : value;
      // git passes by a name no ref can have (`refs/heads//main`).
      if (ref === undefined || !isRef(ref)) continue;
      const first = moves.get(ref);
      if (first && first.source !== source)
        throw new Error(`fatal: Cannot fetch both ${first.source} and ${source} to ${ref}`);
      // Of two lines for one pair the first counts, its `+` too.
      if (!first) moves.set(ref, { source, oid, old: refs.get(ref)?.oid, force });
    }
  }
  const isStale = (ref: string) => {
    const from = pairs.flatMap(({ branch, kept }) => mapRef(kept, branch, ref) ?? []);
    // Of tags only those of a line for all under a name, as isomorphic-git: git brings many again.
    const isAsked = pairs.some(({ kept }) => kept.endsWith('/*') && mapRef(kept, kept, ref));
    if (isTag(ref) && !isAsked) return false;
    return from.length > 0 && !from.some((source) => listed.has(source) || leftOut(source));
  };
  const stale = [...refs].flatMap(([ref, { target }]) =>
    prune && target === undefined && isStale(ref) ? [ref] : [],
  );

  const head = there.get('HEAD');
  const target = head?.startsWith('ref: ') ? head.slice('ref: '.length) : undefined;
  const to =
    target === undefined || leftOut(target)
      ? undefined
      : pairs.flatMap(({ branch, kept }) => mapRef(branch, kept, target) ?? []).at(-1);
  const text = to === undefined ? (target === undefined ? head : there.get(target)) : `ref: ${to}`;
  return {
    moves,
    leftOut: asked.some(leftOut),
    stale,
    head: pairs.length === 0 || !text ? undefined : [`refs/remotes/${remote}/HEAD`, text],
  };
}

/** Once the objects are here: the refs to write, and git's lines of those it would not move. */
export async function judgeMoves(
  repo: Repo,
  moves: FetchMap['moves'],
): Promise<{ written: [ref: string, oid: string][]; rejected: string[] }> {
  // Unasked, git takes each update for a fast-forward.
  const looks = await getSwitch(repo.fs, repo.dir, 'fetch.showForcedUpdates');
  const asks = looks === undefined || configBoolean(looks) !== false;
  const written: [ref: string, oid: string][] = [];
  const rejected: [source: string, ref: string][] = [];
  // Of the column of sources. git leaves out a pair too long for 80 columns.
  let width = 10;
  for (const [ref, { source, oid, old, force }] of moves) {
    // `--prune-tags` may have deleted the tag by then.
    if (oid !== undefined && oid === old && isTag(ref)) written.push([ref, oid]);
    if (oid === undefined || oid === old) continue;
    const [from, to] = [short(source), short(ref)];
    if (source !== 'HEAD' && from.length + to.length + 25 < 80)
      width = Math.max(width, from.length);
    // A tag here: git's own rule (`would clobber existing tag`), not judged.
    const free = force || !asks || old === undefined || isTag(ref);
    if (free || (await isAhead(repo, oid, old))) written.push([ref, oid]);
    else rejected.push([from, to]);
  }
  return {
    written,
    // Since git 2.56 a fetch with one of these pads no summary.
    rejected: rejected.map(
      ([from, to]) => ` ! [rejected] ${from.padEnd(width)} -> ${to}  (non-fast-forward)`,
    ),
  };
}

/** A ref as git names it in a fetch's lines. */
const short = (ref: string): string => ref.replace(/^refs\/(heads|tags|remotes)\//, '');

/** Also where one of them is no commit, or lost: git has nothing to compare. */
async function isAhead(repo: Repo, oid: string, old: string): Promise<boolean> {
  const [ours, theirs] = [await commitOf(repo, old), await commitOf(repo, oid)];
  if (ours === undefined || theirs === undefined) return true;
  return (await mergeBases(repo, ours, theirs)).includes(ours);
}

/** The commit of a tag, too. */
const commitOf = (repo: Repo, oid: string): Promise<string | undefined> =>
  git.readCommit({ ...repo, oid }).then(
    (read) => read.oid,
    (error: unknown) => {
      if (isGitNotFound(error) || error instanceof git.Errors.ObjectTypeError) return undefined;
      throw error;
    },
  );
