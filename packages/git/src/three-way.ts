/**
 * The three-way merge of two commits' files, git's `merge-ort`: it reads and decides, writes nothing.
 * isomorphic-git's own reads every file as UTF-8 and keeps no conflict stages.
 *
 * Renames are not followed (backlog `shell/git-merge-renames`). Where a file stands against a directory,
 * the path is `unsupported`; with `wary`, also where a rename could change the result.
 */
import git, { type WalkerEntry } from 'isomorphic-git';
import { configBoolean } from './config-text.ts';
import { MergeStoppedError } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { type MergeLabels, isBinary, mergeLines } from './line-merge.ts';
import { getSwitch } from './repo-config.ts';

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
  const risks =
    search !== 'none' && (wary || (!conflicts.length && !unsupported.size))
      ? perhapsRenamed(sides, alike, wary, search === 'all')
      : [];
  if (wary) for (const path of risks) unsupported.add(path);
  const renameConflicts = wary ? [] : risks;
  return { entries, blobs, conflicts, unsupported: [...unsupported], renameConflicts };
}

const same = (a: TreeFile | undefined, b: TreeFile | undefined): boolean =>
  a?.oid === b?.oid && a?.mode === b?.mode;
const isFile = ({ mode }: TreeFile): boolean => mode === 0o100644 || mode === 0o100755;
const kindOf = ({ mode }: TreeFile): number => mode & 0o170000;
const directoriesOf = (path: string): string[] =>
  [...path.matchAll(/\//g)].map(({ index }) => path.slice(0, index));

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** What `merge.renames`, or `diff.renames` without it, and `merge.directoryRenames` have git look for. */
async function renameSearch(fs: GitFs, dir: string): Promise<'none' | 'files' | 'all'> {
  let renames = true;
  for (const key of ['diff.renames', 'merge.renames']) {
    const value = await getSwitch(fs, dir, key);
    if (value === undefined) continue;
    const said = /^cop(y|ies)$/i.test(value) || configBoolean(value);
    if (said === undefined)
      throw new MergeStoppedError('refused', `bad boolean config value '${value}' for '${key}'`);
    renames = said;
  }
  if (!renames) return 'none';
  const directories = (await getSwitch(fs, dir, 'merge.directoryrenames')) ?? 'true';
  return configBoolean(directories) === false ? 'files' : 'all';
}

/** Files of one content that a side has no more and those it has new. Of an empty file git sees no move. */
interface Move {
  readonly from: string[];
  readonly to: string[];
}
const EMPTY = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';

function movesOf(base: TreeFiles, side: TreeFiles): Map<string, Move> {
  const moves = new Map<string, Move>();
  const add = (what: keyof Move, files: TreeFiles, without: TreeFiles) => {
    for (const [path, file] of files) {
      if (without.has(path) || file.oid === EMPTY) continue;
      const id = `${kindOf(file)}:${file.oid}`;
      const move = moves.get(id) ?? { from: [], to: [] };
      move[what].push(path);
      moves.set(id, move);
    }
  };
  add('from', base, side);
  add('to', side, base);
  return moves;
}

/**
 * Where a rename is sure to stop git though every path merges: a file gone on both sides that one of
 * them moved elsewhere, a new file in a directory the other side moved. By whole files only; of equal
 * ones any may have become any. With `wary` whatever a rename could change.
 */
function perhapsRenamed(
  [base, ours, theirs]: Sides,
  alike: string[],
  wary: boolean,
  directories: boolean,
): string[] {
  const added = (files: TreeFiles) => [...files.keys()].filter((path) => !base.has(path));
  const [left, right] = [added(ours), added(theirs)];
  if (!left.length && !right.length) return [];
  // With the same paths gone and new on both sides, git pairs them alike.
  if (
    left.length === right.length &&
    left.every((path) => same(ours.get(path), theirs.get(path))) &&
    [...base.keys()].every((path) => ours.has(path) === theirs.has(path))
  )
    return [];

  const risks = new Set<string>();
  const [mine, other] = [movesOf(base, ours), movesOf(base, theirs)];
  if (wary) {
    for (const path of base.keys()) if (!ours.has(path) && !theirs.has(path)) risks.add(path);
  } else {
    for (const [id, here] of mine) {
      const there = other.get(id);
      const gone = here.from.filter((path) => !theirs.has(path));
      const both = here.to.filter((path) => same(ours.get(path), theirs.get(path))).length;
      // What one side alone has new can all come from what it alone has not.
      const apart = ({ from, to }: Move) => to.length - both <= from.length - gone.length;
      if (there && gone.length > both && !(apart(here) && apart(there)))
        for (const path of gone) risks.add(path);
    }
  }

  const inside = (files: TreeFiles) => new Set([...alike, ...files.keys()].flatMap(directoriesOf));
  const had = inside(base);
  const [hasOurs, hasTheirs] = [inside(ours), inside(theirs)];
  for (const [side, moves, has, there, hasThere] of [
    [ours, mine, hasOurs, right, hasTheirs],
    [theirs, other, hasTheirs, left, hasOurs],
  ] as const) {
    if (!directories) break;
    // git asks where a directory went for a file new right in it. Then it also knows it of the lost
    // directories below, from the files right in them.
    const asked = new Set(there.map(parentOf).filter((dir) => had.has(dir) && !has.has(dir)));
    if (!asked.size) continue;
    const lost = new Map<string, string[]>();
    for (const path of there) {
      let below = false;
      for (const dir of directoriesOf(path)) {
        below ||= asked.has(dir);
        if (!below || !had.has(dir)) continue;
        const paths = lost.get(dir) ?? [];
        paths.push(path);
        lost.set(dir, paths);
      }
    }
    const warn = (dir: string) => {
      for (const path of lost.get(dir) ?? []) risks.add(path);
    };
    if (wary) {
      for (const dir of lost.keys()) warn(dir);
      continue;
    }
    // Into a directory that is gone there git moves nothing.
    const shut = (place: string) => had.has(place) && !hasThere.has(place);
    for (const [dir, { places, open }] of placesOf(moves, shut)) {
      warn(dir);
      const [place, second] = places.keys();
      // `a/b/f` as `c/b/f`: `a/b` went to `c/b` and `a` to `c`.
      if (place !== undefined && second === undefined && !open)
        for (let [from, to] = [dir, place]; from && nameOf(from) === nameOf(to); ) {
          [from, to] = [parentOf(from), parentOf(to)];
          if (asked.has(from)) warn(from);
        }
      // Below a lost directory it also stops at one whose files went to two places alike.
      const above = directoriesOf(dir).filter((name) => asked.has(name));
      const [most, next] = [...places.values()].sort((a, b) => b - a);
      if (!above.length || open || most === undefined || most !== next) continue;
      const files = [...base.keys()].filter((path) => parentOf(path) === dir && !side.has(path));
      const known = [...places.values()].reduce((sum, count) => sum + count, 0);
      if (known === files.length) for (const name of above) warn(name);
    }
  }
  return [...risks].sort();
}

interface Places {
  /** How many files went to each. */
  readonly places: Map<string, number>;
  /** Equal files went to several: to which is open. */
  open: boolean;
}

/** Where the files right in a directory are sure to have gone; not of one with a file in a `shut` place. */
function placesOf(
  moves: ReadonlyMap<string, Move>,
  shut: (place: string) => boolean,
): Map<string, Places> {
  const all = new Map<string, Places>();
  const out = new Set<string>();
  for (const { from, to } of moves.values()) {
    if (!to.length) continue;
    const dirs = new Map<string, number>();
    for (const dir of from.map(parentOf)) dirs.set(dir, (dirs.get(dir) ?? 0) + 1);
    // Which of them kept its file is open.
    if (dirs.size > 1 && from.length > to.length) continue;
    const [place = '', ...more] = new Set(to.map(parentOf));
    const closed = [place, ...more].some(shut);
    for (const [dir, count] of dirs) {
      if (closed) out.add(dir);
      const found = all.get(dir) ?? { places: new Map<string, number>(), open: false };
      if (more.length) found.open = true;
      else found.places.set(place, (found.places.get(place) ?? 0) + Math.min(count, to.length));
      all.set(dir, found);
    }
  }
  for (const dir of out) all.delete(dir);
  return all;
}
