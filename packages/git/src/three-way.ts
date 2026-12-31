/**
 * The three-way merge of two commits' files, git's `merge-ort`: it reads and decides, writes nothing.
 * isomorphic-git's own reads every file as UTF-8 and keeps no conflict stages.
 *
 * Renames are not followed (backlog `shell/git-merge-renames`). Where a file stands against a directory,
 * the path is `unsupported`; with `wary`, also where a rename could change the result.
 */
import git, { type WalkerEntry } from 'isomorphic-git';
import { configBoolean, configNumber } from './config-text.ts';
import { MergeStoppedError } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { type MergeLabels, isBinary, mergeLines } from './line-merge.ts';
import { getSwitch } from './repo-config.ts';
import { farInSize, similarity, spans } from './staged-names.ts';

export interface TreeFile {
  readonly oid: string;
  readonly mode: number;
}
/** Files of a commit by path. */
type TreeFiles = Map<string, TreeFile>;
type Sides = [base: TreeFiles, ours: TreeFiles, theirs: TreeFiles];

export interface MergeConflict {
  readonly path: string;
  readonly kind: 'content' | 'add/add' | 'modify/delete' | 'delete/modify' | 'binary';
  /** Stages 1, 2 and 3 of the index. */
  readonly base?: TreeFile;
  readonly ours?: TreeFile;
  readonly theirs?: TreeFile;
  /** The file as git merges it, markers included. Without it git leaves ours, or the side that has one. */
  readonly merged?: Uint8Array;
  /** The mode git leaves the file with. */
  readonly mode: number;
}
export interface ThreeWayResult {
  /** What changes against ours without dispute; `null`: the file goes. */
  readonly entries: ReadonlyMap<string, TreeFile | null>;
  /** Contents in `entries` that no commit has yet. */
  readonly blobs: ReadonlyMap<string, Uint8Array>;
  readonly conflicts: readonly MergeConflict[];
  /** Paths git decides by means this merge has not. */
  readonly unsupported: readonly string[];
  /** A clean path-by-path result that a rename could invalidate. */
  readonly renameConflicts: readonly string[];
  /** Past a limit files were compared by an equal name alone; what to tell of it. */
  readonly skipped?: string;
}

/** `base`, `ours`, `theirs`: commits or trees. */
export async function threeWay(
  { fs, dir }: { fs: GitFs; dir: string },
  refs: { base: string; ours: string; theirs: string },
  labels: MergeLabels,
  wary = false,
): Promise<ThreeWayResult> {
  const cache = {};
  const sides: Sides = [new Map(), new Map(), new Map()];
  const [base, ours, theirs] = sides;
  const alike: string[] = [];
  const entries = new Map<string, TreeFile | null>();
  const blobs = new Map<string, Uint8Array>();
  const conflicts: MergeConflict[] = [];
  const unsupported = new Set<string>();
  await git.walk({
    fs,
    dir,
    cache,
    trees: [refs.base, refs.ours, refs.theirs].map((ref) => git.TREE({ ref })),
    map: async (path, found: (WalkerEntry | null)[]) => {
      const oids = await Promise.all(found.map((entry) => entry?.oid()));
      const equal = oids.every((oid) => oid === oids[0]);
      const [from, one, two] = await Promise.all(found.map((entry) => entry?.type()));
      // A file and a directory changed places here, and the other side has neither: a rename, maybe.
      if (from && !(one && two) && (one ?? two ?? from) !== from) unsupported.add(path);
      for (const [i, entry] of found.entries()) {
        if (!entry) continue;
        if ([from, one, two][i] !== 'tree') {
          sides[i]?.set(path, { oid: oids[i] as string, mode: await entry.mode() });
        } else if (equal) {
          alike.push(`${path}/`);
          return null;
        }
      }
      return;
    },
  });

  const read = async (file: TreeFile): Promise<Uint8Array> =>
    (await git.readBlob({ fs, dir, cache, oid: file.oid })).blob;
  const none = new Uint8Array();

  for (const path of new Set([...ours.keys(), ...theirs.keys(), ...base.keys()])) {
    const [from, one, two] = [base.get(path), ours.get(path), theirs.get(path)];
    if (same(one, two) || same(from, two)) continue;
    if (same(from, one)) {
      entries.set(path, two ?? null);
      continue;
    }
    const stages = { path, base: from, ours: one, theirs: two };
    if (!one || !two) {
      const { mode } = (one ?? two) as TreeFile;
      conflicts.push({ ...stages, mode, kind: one ? 'modify/delete' : 'delete/modify' });
      continue;
    }
    const mode = from?.mode === one.mode ? two.mode : one.mode;
    const settled = one.mode === two.mode || from?.mode === one.mode || from?.mode === two.mode;
    // One side alone changed the content, or both alike.
    const changed = one.oid === from?.oid ? two : one;
    const alone = from && [from.oid, one.oid].includes(changed === one ? two.oid : one.oid);
    if (alone && settled && kindOf(one) === kindOf(two)) {
      entries.set(path, { oid: changed.oid, mode });
      continue;
    }
    if (![from ?? one, one, two].every(isFile)) {
      unsupported.add(path);
      continue;
    }
    // Nothing to merge but a mode no base decides.
    if (one.oid === two.oid) {
      conflicts.push({ ...stages, mode, kind: 'add/add' });
      continue;
    }
    const [old, mine, other] = [from ? await read(from) : none, await read(one), await read(two)];
    if ([old, mine, other].some(isBinary)) {
      conflicts.push({ ...stages, mode, kind: 'binary' });
      continue;
    }
    const { clean, bytes } = mergeLines(old, mine, other, labels);
    if (clean && (from || one.mode === two.mode)) {
      const { oid } = await git.hashBlob({ object: bytes });
      blobs.set(oid, bytes);
      entries.set(path, { oid, mode });
    } else {
      conflicts.push({ ...stages, mode, kind: from ? 'content' : 'add/add', merged: bytes });
    }
  }

  const disputed = conflicts.map(({ path }) => path);
  const after = new Set([...ours.keys(), ...entries.keys(), ...disputed, ...unsupported]);
  for (const [path, entry] of entries) if (!entry) after.delete(path);
  for (const path of after) {
    if (directoriesOf(path).some((above) => after.has(above))) unsupported.add(path);
  }
  const search = await renameSearch(fs, dir);
  const { risks, skipped } =
    search.renames && (wary || (!conflicts.length && !unsupported.size))
      ? await perhapsRenamed(sides, alike, read, wary, search)
      : { risks: [] };
  if (wary) for (const path of risks) unsupported.add(path);
  const renameConflicts = wary ? [] : risks;
  return { entries, blobs, conflicts, unsupported: [...unsupported], renameConflicts, skipped };
}

const same = (a: TreeFile | undefined, b: TreeFile | undefined): boolean =>
  a?.oid === b?.oid && a?.mode === b?.mode;
const isFile = ({ mode }: TreeFile): boolean => mode === 0o100644 || mode === 0o100755;
const kindOf = ({ mode }: TreeFile): number => mode & 0o170000;
const directoriesOf = (path: string): string[] =>
  [...path.matchAll(/\//g)].map(({ index }) => path.slice(0, index));

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The most pairs of files compared on a side; git's own limit is 7000 squared. */
const MOST_PAIRS = 100_000;
const EMPTY = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';

interface RenameSearch {
  readonly renames: boolean;
  readonly directories: boolean;
  /** Pairs of files to compare on a side. */
  readonly limit: number;
}

/** What `merge.renames`, `merge.renameLimit`, those of `diff` without them, and `merge.directoryRenames` say. */
async function renameSearch(fs: GitFs, dir: string): Promise<RenameSearch> {
  let [renames, side] = [true, 0];
  for (const verb of ['diff', 'merge']) {
    const value = await getSwitch(fs, dir, `${verb}.renamelimit`);
    if (value !== undefined) side = configNumber(value, `${verb}.renamelimit`);
  }
  for (const key of ['diff.renames', 'merge.renames']) {
    const value = await getSwitch(fs, dir, key);
    if (value === undefined) continue;
    const said = /^cop(y|ies)$/i.test(value) || configBoolean(value);
    if (said === undefined)
      throw new MergeStoppedError('refused', `bad boolean config value '${value}' for '${key}'`);
    renames = said;
  }
  const directories = (await getSwitch(fs, dir, 'merge.directoryrenames')) ?? 'true';
  return {
    renames,
    directories: configBoolean(directories) !== false,
    limit: side > 0 ? Math.min(side ** 2, MOST_PAIRS) : MOST_PAIRS,
  };
}

type Named = [path: string, file: TreeFile];

/** What exact moves left on a side. */
interface Comparison {
  readonly sources: Named[];
  /** `sources` and the files gone that no rename of matters. */
  readonly gone: Named[];
  readonly targets: Named[];
  /** Fewer of the sources can be left: an exact copy has one of them, which one is open. */
  readonly spent: number;
  /** Where exact moves took files of a directory. */
  readonly moves: ReadonlyMap<string, ReadonlySet<string>>;
  readonly pair: (source: Named, target: Named) => void;
  /** Of a file gone on both sides: the new names it is like. */
  readonly found: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Each of `to` can have come from each of `from`. */
interface Move {
  readonly from: readonly Named[];
  readonly to: readonly Named[];
}

/** Files gone and new by content. Of an empty file git sees no move. */
function alikeOf(gone: Named[], here: Named[]): Map<string, { from: Named[]; to: Named[] }> {
  const groups = new Map<string, { from: Named[]; to: Named[] }>();
  for (const [part, files] of [
    ['from', gone],
    ['to', here],
  ] as const)
    for (const named of files) {
      const file = named[1];
      if (file.oid === EMPTY) continue;
      const id = `${kindOf(file)}:${file.oid}`;
      const group = groups.get(id) ?? { from: [], to: [] };
      group[part].push(named);
      groups.set(id, group);
    }
  return groups;
}

const samePaths = (a: readonly Named[], b: readonly Named[]): boolean => {
  const paths = new Set(a.map(([path]) => path));
  return a.length === b.length && b.every(([path]) => paths.has(path));
};

/**
 * Files gone on both sides, if there is a new one; new files in a directory gone on the other side.
 * Without them renames make no conflict that the paths do not show.
 */
async function perhapsRenamed(
  [base, ours, theirs]: Sides,
  alike: string[],
  read: (file: TreeFile) => Promise<Uint8Array>,
  wary: boolean,
  { directories, limit }: RenameSearch,
): Promise<{ risks: string[]; skipped?: string }> {
  const added = (files: TreeFiles) => [...files].filter(([path]) => !base.has(path));
  const left = added(ours);
  const right = added(theirs);
  if (!left.length && !right.length) return { risks: [] };
  // With the same paths gone and new on both sides, git pairs them alike.
  if (
    left.length === right.length &&
    left.every(([path, file]) => same(file, theirs.get(path))) &&
    [...base.keys()].every((path) => ours.has(path) === theirs.has(path))
  )
    return { risks: [] };

  const inside = (files: TreeFiles) => new Set([...alike, ...files.keys()].flatMap(directoriesOf));
  const had = inside(base);
  const risks = new Set<string>();
  const comparisons: Comparison[] = [];
  const splits: (() => void)[] = [];
  /** Of a new file that is the same on both sides: what it may come from. */
  const commonSources = new Map<string, (readonly Named[])[]>();
  const goneFrom = (side: TreeFiles) => [...base].filter(([path]) => !side.has(path));
  const [goneLeft, goneRight] = [goneFrom(ours), goneFrom(theirs)];
  const [exactLeft, exactRight] = [alikeOf(goneLeft, left), alikeOf(goneRight, right)];
  for (const [side, other, here, there, gone, exact, exactThere] of [
    [ours, theirs, left, right, goneLeft, exactLeft, exactRight],
    [theirs, ours, right, left, goneRight, exactRight, exactLeft],
  ] as const) {
    const has = inside(side);
    // git asks where a directory went for a file new right in it. Then it also knows it of the lost
    // directories below, from the files right in them.
    const asked = new Set<string>();
    for (const [path] of there) {
      const parent = parentOf(path);
      if (had.has(parent) && !has.has(parent)) asked.add(parent);
    }
    const lost = new Map<string, string[]>();
    for (const [path] of asked.size ? there : []) {
      let below = false;
      for (const dir of directoriesOf(path)) {
        below ||= asked.has(dir);
        if (!below || !had.has(dir)) continue;
        const paths = lost.get(dir) ?? [];
        paths.push(path);
        lost.set(dir, paths);
      }
    }
    if (wary) {
      if (directories) for (const path of [...lost.values()].flat()) risks.add(path);
      for (const [path] of gone) if (!other.has(path)) risks.add(path);
      continue;
    }
    const sources = gone.filter(
      ([path]) => !other.has(path) || directoriesOf(path).some((dir) => lost.has(dir)),
    );
    if (!here.length || !sources.length) continue;
    const all: Move[] = [];
    const warn = (dir: string) => {
      for (const path of (directories && lost.get(dir)) || []) risks.add(path);
      if (lost.has(dir)) lost.set(dir, []);
    };
    const moveDirectories = (move: Move) => {
      const { from, to } = move;
      all.push(move);
      const places = new Set(to.map(([name]) => parentOf(name)));
      for (const dir of new Set(from.map(([path]) => parentOf(path)))) {
        warn(dir);
        // `a/b/f` as `c/b/f`: `a/b` went to `c/b` and `a` to `c`.
        for (const place of places)
          for (let [was, is] = [dir, place]; was; ) {
            if (asked.has(was)) warn(was);
            if (nameOf(was) !== nameOf(is)) break;
            [was, is] = [parentOf(was), parentOf(is)];
          }
      }
    };
    const found = new Map<string, Set<string>>();
    const pair = (source: Named, target: Named) => {
      record({ from: [source], to: [target] });
      if (other.has(source[0])) return;
      const names = found.get(source[0]) ?? new Set();
      found.set(source[0], names.add(target[0]));
    };
    const record = (move: Move) => {
      if (lost.size) moveDirectories(move);
      const common = move.to.filter(([name, file]) => same(file, other.get(name)));
      for (const [name] of common) {
        const lists = commonSources.get(name) ?? [];
        lists.push(move.from);
        commonSources.set(name, lists);
      }
      if (common.length < move.to.length)
        for (const [path] of move.from) if (!other.has(path)) risks.add(path);
    };
    // Below a lost directory git also stops at one whose files went to two places alike.
    splits.push(() => {
      for (const dir of scattered(all))
        for (const above of [dir, ...directoriesOf(dir)]) warn(above);
    });
    // Exact moves first, on both sides: they need no reading and no limit.
    const relevant = new Set(sources);
    const rest: { from: Named[]; to: Named[]; spent: number } = { from: [], to: [], spent: 0 };
    const moves = new Map<string, Set<string>>();
    for (const [id, { from, to }] of exact) {
      const twin = exactThere.get(id);
      // The same files gone and new on both sides: git pairs them alike.
      if (twin && samePaths(from, twin.from) && samePaths(to, twin.to)) {
        if (lost.size && to.length) moveDirectories({ from, to });
      } else if (from.length && to.length) record({ from, to });
      if (to.length)
        for (const dir of new Set(from.map(([path]) => parentOf(path)))) {
          const places = moves.get(dir) ?? new Set();
          for (const [name] of to) places.add(parentOf(name));
          moves.set(dir, places);
        }
      // Each has one of the others, and none of the fewer is left to compare.
      if (from.length > to.length) {
        for (const named of from) rest.from.push(named);
        if (to.length)
          rest.spent += Math.min(to.length, from.filter((f) => relevant.has(f)).length);
      } else for (const named of from.length < to.length ? to : []) rest.to.push(named);
    }
    comparisons.push({
      sources: rest.from.filter((named) => relevant.has(named)),
      gone: rest.from,
      targets: rest.to,
      spent: rest.spent,
      moves,
      pair,
      found,
    });
  }

  function checkCommon() {
    const seen = new Set<readonly Named[]>();
    for (const lists of commonSources.values()) {
      const first = lists[0]?.[0]?.[0];
      if (lists.every((files) => files.length === 1 && files[0]?.[0] === first)) continue;
      for (const files of lists) {
        if (seen.has(files)) continue;
        seen.add(files);
        for (const [path] of files) if (!ours.has(path) && !theirs.has(path)) risks.add(path);
      }
    }
  }
  checkCommon();
  if (risks.size) return { risks: [...risks].sort() };
  let needed = 0;
  // Choosing a single winner among duplicates can miss the source git uses.
  for (const side of comparisons) {
    let { sources, targets } = side;
    const over = () => (sources.length - side.spent) * targets.length > limit;
    if (over()) {
      const paired = await sameNames(side, read);
      sources = sources.filter((named) => !paired.has(named));
      targets = targets.filter((named) => !paired.has(named));
    }
    if (over()) needed = Math.max(needed, sources.length - side.spent, targets.length);
    else await compareAll(sources, targets, read, side.pair);
  }
  checkCommon();
  // What both sides have, git pairs alike if it has the same to choose from and begins with the same name.
  const [one, two] = comparisons;
  if (one && two) {
    const [first, second] = [namesakes(one), namesakes(two)];
    for (const path of new Set([...one.found.keys(), ...two.found.keys()])) {
      const [a, b] = [one, two].map(({ found }) => found.get(path) ?? new Set<string>());
      const begins = (of: typeof first) =>
        of(path)
          .map(([name]) => name)
          .filter((name) => a?.has(name))
          .sort()
          .join('\0');
      if (a?.size !== b?.size || [...(a ?? [])].some((name) => !b?.has(name))) risks.add(path);
      else if (a && a.size > 1 && begins(first) !== begins(second)) risks.add(path);
    }
  }
  for (const check of splits) check();
  if (!needed) return { risks: [...risks].sort() };
  const advice =
    limit < MOST_PAIRS
      ? `you may want to set your merge.renamelimit variable to at least ${needed} and retry the command.`
      : `rifty compares at most ${MOST_PAIRS} pairs of files on each side; a file renamed and changed may have gone unnoticed.`;
  const skipped = `exhaustive rename detection was skipped due to too many files.\n${advice}`;
  return { risks: [...risks].sort(), skipped };
}

type Read = (file: TreeFile) => Promise<Uint8Array>;

async function compareAll(
  from: Named[],
  to: Named[],
  read: Read,
  pair: Comparison['pair'],
): Promise<void> {
  const [sources, targets] = [from, to].map((files) => files.filter(([, file]) => isFile(file)));
  if (!sources?.length || !targets?.length) return;
  // Tables of the shorter list stay, at most 316; those of all files at once would not fit in memory.
  const bySource = sources.length < targets.length;
  const [few, many] = bySource ? [sources, targets] : [targets, sources];
  const kept = [];
  for (const one of few) kept.push({ one, table: spans(await read(one[1])) });
  for (const two of many) {
    const bytes = await read(two[1]);
    const near = kept.filter(({ table }) => !farInSize(table.size, bytes.length));
    if (!near.length) continue;
    const table = spans(bytes);
    for (const { one, table: other } of near) {
      if (similarity(other, table) < 50) continue;
      if (bySource) pair(one, two);
      else pair(two, one);
    }
  }
}

/**
 * The new files git compares a file with first, and whatever the limit: the one of its name when that is
 * alone on both sides, else the one in the directory where exact moves took its neighbours.
 */
function namesakes({ gone, targets, moves }: Comparison): (path: string) => Named[] {
  const names = (files: Named[]) => {
    const found = new Map<string, Named | undefined>();
    for (const named of files) {
      const name = nameOf(named[0]);
      found.set(name, found.has(name) ? undefined : named);
    }
    return found;
  };
  const [from, to] = [names(gone), names(targets)];
  const byPath = new Map(targets.map((named) => [named[0], named]));
  return (path) => {
    const name = nameOf(path);
    const only = from.get(name) && to.get(name);
    if (only) return [only];
    const places = [...(moves.get(parentOf(path)) ?? [])];
    return places.map((dir) => byPath.get(`${dir}/${name}`)).filter((named) => named !== undefined);
  };
}

/** Of these the pairs that count: at least 75 % alike. */
async function sameNames(side: Comparison, read: Read): Promise<Set<Named>> {
  const paired = new Set<Named>();
  const candidates = namesakes(side);
  for (const source of side.sources) {
    if (!isFile(source[1])) continue;
    for (const target of candidates(source[0])) {
      if (!isFile(target[1])) continue;
      const [a, b] = [await read(source[1]), await read(target[1])];
      if (farInSize(a.length, b.length) || similarity(spans(a), spans(b)) < 75) continue;
      side.pair(source, target);
      paired.add(source).add(target);
    }
  }
  return paired;
}

/** Directories with no one place that surely took the most of their files. */
function scattered(moves: readonly Move[]): string[] {
  const claims = new Map<string, number>();
  for (const { to } of moves)
    for (const [name] of to) claims.set(name, (claims.get(name) ?? 0) + 1);
  const files = new Map<string, { dirs: Set<string>; sure: boolean }>();
  for (const { from, to } of moves) {
    const dirs = new Set(to.map(([name]) => parentOf(name)));
    const enough = from.length <= to.length && to.some(([name]) => claims.get(name) === 1);
    for (const [path] of from) {
      const file = files.get(path) ?? { dirs: new Set(), sure: false };
      for (const dir of dirs) file.dirs.add(dir);
      file.sure ||= enough;
      files.set(path, file);
    }
  }
  const places = new Map<string, Map<string, { sure: number; most: number }>>();
  for (const [path, { dirs, sure }] of files) {
    const counts = places.get(parentOf(path)) ?? new Map();
    places.set(parentOf(path), counts);
    for (const dir of dirs) {
      const { sure: n, most } = counts.get(dir) ?? { sure: 0, most: 0 };
      counts.set(dir, { sure: n + Number(sure && dirs.size === 1), most: most + 1 });
    }
  }
  const settled = (counts: Map<string, { sure: number; most: number }>) =>
    [...counts].some(([dir, { sure }]) =>
      [...counts].every(([rival, { most }]) => rival === dir || most < sure),
    );
  return [...places].filter(([, counts]) => !settled(counts)).map(([dir]) => dir);
}
