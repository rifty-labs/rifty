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
  readonly renameConflicts: string[] | RenameLimit;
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
      ? await perhapsRenamed(sides, alike, read, wary, search === 'all')
      : [];
  if (wary && Array.isArray(risks)) for (const path of risks) unsupported.add(path);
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

interface RenameLimit {
  deleted: number;
  added: number;
}
type Named = [path: string, file: TreeFile];

/**
 * Files gone on both sides, if there is a new one; new files in a directory gone on the other side.
 * Without them renames make no conflict that the paths do not show.
 */
async function perhapsRenamed(
  [base, ours, theirs]: Sides,
  alike: string[],
  read: (file: TreeFile) => Promise<Uint8Array>,
  wary: boolean,
  directories: boolean,
): Promise<string[] | RenameLimit> {
  const added = (files: TreeFiles) => [...files].filter(([path]) => !base.has(path));
  const left = added(ours);
  const right = added(theirs);
  if (!left.length && !right.length) return [];
  // With the same paths gone and new on both sides, git pairs them alike.
  if (
    left.length === right.length &&
    left.every(([path, file]) => same(file, theirs.get(path))) &&
    [...base.keys()].every((path) => ours.has(path) === theirs.has(path))
  )
    return [];

  const inside = (files: TreeFiles) => new Set([...alike, ...files.keys()].flatMap(directoriesOf));
  const had = inside(base);
  const risks = new Set<string>();
  const comparisons: {
    sources: Named[];
    targets: Named[];
    record: (path: string, target: Named) => void;
  }[] = [];
  const splits: (() => void)[] = [];
  /** Of a new file that is the same on both sides: what it may come from. */
  const commonSources = new Map<string, Set<string>>();
  for (const [side, other, here, there] of [
    [ours, theirs, left, right],
    [theirs, ours, right, left],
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
    const gone = [...base].filter(([path]) => !side.has(path));
    if (wary) {
      if (directories) for (const path of [...lost.values()].flat()) risks.add(path);
      for (const [path] of gone) if (!other.has(path)) risks.add(path);
      continue;
    }
    const sources = gone.filter(
      ([path]) => !other.has(path) || directoriesOf(path).some((dir) => lost.has(dir)),
    );
    if (!here.length || !sources.length) continue;
    const pairs: [from: string, to: string][] = [];
    const warn = (dir: string) => {
      for (const path of (directories && lost.get(dir)) || []) risks.add(path);
      if (lost.has(dir)) lost.set(dir, []);
    };
    const record = (path: string, [name, file]: Named) => {
      if (lost.size) pairs.push([path, name]);
      if (same(file, other.get(name)))
        commonSources.set(name, (commonSources.get(name) ?? new Set()).add(path));
      else if (!other.has(path)) risks.add(path);
      // `a/b/f` as `c/b/f`: `a/b` went to `c/b` and `a` to `c`.
      warn(parentOf(path));
      for (let [from, to] = [parentOf(path), parentOf(name)]; from; ) {
        if (asked.has(from)) warn(from);
        if (nameOf(from) !== nameOf(to)) break;
        [from, to] = [parentOf(from), parentOf(to)];
      }
    };
    // Below a lost directory git also stops at one whose files went to two places alike.
    splits.push(() => {
      for (const dir of scattered(pairs))
        for (const above of [dir, ...directoriesOf(dir)]) warn(above);
    });
    // Exact moves first, on both sides: they need no reading and no limit.
    const byId = new Map<string, string[]>();
    const key = (file: TreeFile) => `${kindOf(file)}:${file.oid}`;
    for (const [path, file] of gone) {
      if (file.oid === 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391') continue;
      const paths = byId.get(key(file)) ?? [];
      paths.push(path);
      byId.set(key(file), paths);
    }
    const destinations = new Map<string, number>();
    for (const [, file] of here)
      destinations.set(key(file), (destinations.get(key(file)) ?? 0) + 1);
    const targets: Named[] = [];
    for (const target of here) {
      const id = key(target[1]);
      const exact = byId.get(id) ?? [];
      for (const path of exact) record(path, target);
      if (isFile(target[1]) && exact.length < (destinations.get(id) ?? 1)) targets.push(target);
    }
    // git gives each of them one of the exact names, and none is left to compare.
    const taken = (file: TreeFile) => {
      const id = key(file);
      return (destinations.get(id) ?? 0) >= (byId.get(id)?.length ?? Number.POSITIVE_INFINITY);
    };
    comparisons.push({
      sources: sources.filter(([, file]) => isFile(file) && !taken(file)),
      targets,
      record,
    });
  }

  function checkCommon() {
    for (const paths of commonSources.values()) {
      if (paths.size < 2) continue;
      for (const path of paths) if (!ours.has(path) && !theirs.has(path)) risks.add(path);
    }
  }
  checkCommon();
  if (risks.size) return [...risks].sort();
  const count = comparisons.reduce((n, c) => n + c.sources.length * c.targets.length, 0);
  if (count > 100_000) {
    // A file gone on both sides is one.
    const paths = (what: 'sources' | 'targets') =>
      new Set(
        comparisons
          .filter((c) => c.sources.length && c.targets.length)
          .flatMap((c) => c[what].map(([path]) => path)),
      ).size;
    return { deleted: paths('sources'), added: paths('targets') };
  }
  // Choosing a single winner among duplicates can miss the source git uses.
  for (const { sources, targets, record } of comparisons) {
    // Tables of the shorter list stay, at most 316; those of all files at once would not fit in memory.
    const bySource = sources.length < targets.length;
    const [few, many] = bySource ? [sources, targets] : [targets, sources];
    if (!few.length) continue;
    const kept = [];
    for (const one of few) kept.push({ one, table: spans(await read(one[1])) });
    for (const two of many) {
      const bytes = await read(two[1]);
      const near = kept.filter(({ table }) => !farInSize(table.size, bytes.length));
      if (!near.length) continue;
      const table = spans(bytes);
      for (const { one, table: other } of near) {
        // Of two empty files it is no number: git pairs none.
        const pair = similarity(other, table) >= 50;
        if (pair && bySource) record(one[0], two);
        else if (pair) record(two[0], one);
      }
    }
  }
  checkCommon();
  for (const check of splits) check();
  return [...risks].sort();
}

/** Directories of `pairs` with no one place that surely took the most of their files. */
function scattered(pairs: [from: string, to: string][]): string[] {
  const names = new Map<string, Set<string>>();
  const claims = new Map<string, number>();
  for (const [from, to] of pairs) {
    names.set(from, (names.get(from) ?? new Set()).add(to));
    claims.set(to, (claims.get(to) ?? 0) + 1);
  }
  const places = new Map<string, Map<string, { sure: number; most: number }>>();
  for (const [from, all] of names) {
    const dirs = new Set([...all].map(parentOf));
    const sure = dirs.size === 1 && [...all].some((name) => claims.get(name) === 1);
    const counts = places.get(parentOf(from)) ?? new Map();
    places.set(parentOf(from), counts);
    for (const dir of dirs) {
      const { sure: n, most } = counts.get(dir) ?? { sure: 0, most: 0 };
      counts.set(dir, { sure: n + Number(sure), most: most + 1 });
    }
  }
  const settled = (counts: Map<string, { sure: number; most: number }>) =>
    [...counts].some(([dir, { sure }]) =>
      [...counts].every(([rival, { most }]) => rival === dir || most < sure),
    );
  return [...places].filter(([, counts]) => !settled(counts)).map(([dir]) => dir);
}
