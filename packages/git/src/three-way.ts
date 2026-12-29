/**
 * The three-way merge of two commits' files, git's `merge-ort`: it reads and decides, writes nothing.
 * isomorphic-git's own reads every file as UTF-8 and keeps no conflict stages.
 *
 * Renames are not followed (backlog `shell/git-merge-renames`). Where a file stands against a directory,
 * the path is `unsupported`; with `wary`, also where a rename could change the result.
 */
import git, { type WalkerEntry } from 'isomorphic-git';
import type { GitFs } from './fs-adapter.ts';
import { type MergeLabels, isBinary, mergeLines } from './line-merge.ts';
import { similarity, spans } from './staged-names.ts';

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
  const risks =
    wary || (!conflicts.length && !unsupported.size)
      ? await perhapsRenamed(sides, alike, read, wary)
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

interface RenameLimit {
  deleted: number;
  added: number;
}

/**
 * Files gone on both sides, if there is a new one; new files in a directory gone on the other side.
 * Without them renames make no conflict that the paths do not show.
 */
async function perhapsRenamed(
  [base, ours, theirs]: Sides,
  alike: string[],
  read: (file: TreeFile) => Promise<Uint8Array>,
  wary: boolean,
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

  const cache = new Map<string, ReturnType<typeof spans>>();
  async function measure(file: TreeFile) {
    const value = spans(await read(file));
    cache.set(file.oid, value);
    return value;
  }
  const inside = (files: TreeFiles) => new Set([...alike, ...files.keys()].flatMap(directoriesOf));
  const had = inside(base);
  const risks = new Set<string>();
  const comparisons = [];
  const commonSources = new Map<string, Set<string>>();
  let deleted = 0;
  let addedCount = 0;
  for (const [side, other, here, there] of [
    [ours, theirs, left, right],
    [theirs, ours, right, left],
  ] as const) {
    const has = inside(side);
    const lost = new Map<string, string[]>();
    for (const [path] of there) {
      const dir = directoriesOf(path).find((name) => had.has(name) && !has.has(name));
      if (!dir) continue;
      if (wary) risks.add(path);
      else {
        const paths = lost.get(dir) ?? [];
        paths.push(path);
        lost.set(dir, paths);
      }
    }
    const gone = [...base].filter(([path]) => !side.has(path));
    if (wary) {
      for (const [path] of gone) if (!other.has(path)) risks.add(path);
      continue;
    }
    const shared = gone.filter(([path]) => !other.has(path));
    if (!here.length || (!lost.size && !shared.length)) continue;
    deleted += gone.length;
    addedCount += here.length;
    const record = (path: string, common: Set<string> | undefined) => {
      if (common) common.add(path);
      else if (!other.has(path)) risks.add(path);
      if (!lost.size) return;
      for (const dir of directoriesOf(path)) {
        for (const added of lost.get(dir) ?? []) risks.add(added);
        lost.delete(dir);
      }
    };
    // Check exact moves on both sides before the limit on inexact comparisons.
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
    for (const [name, target] of here) {
      let common: Set<string> | undefined;
      if (same(target, other.get(name))) {
        common = commonSources.get(name) ?? new Set<string>();
        commonSources.set(name, common);
      }
      const id = key(target);
      const exact = byId.get(id) ?? [];
      for (const path of exact) record(path, common);
      if (!isFile(target) || exact.length >= (destinations.get(id) ?? 1)) continue;
      const sources = common || lost.size ? gone : shared;
      if (sources.length) comparisons.push({ sources, target, common, record });
    }
  }

  function checkCommon() {
    for (const paths of commonSources.values()) {
      if (paths.size < 2) continue;
      for (const path of paths) if (!ours.has(path) && !theirs.has(path)) risks.add(path);
    }
  }
  checkCommon();
  if (risks.size) return [...risks].sort();
  const count = comparisons.reduce((total, { sources }) => total + sources.length, 0);
  if (count > 100_000) return { deleted, added: addedCount };
  // Choosing a single winner among duplicates can miss the source git uses.
  for (const { sources, target, common, record } of comparisons) {
    const b = cache.get(target.oid) ?? (await measure(target));
    for (const [path, file] of sources) {
      if (!isFile(file)) continue;
      const a = cache.get(file.oid) ?? (await measure(file));
      if (similarity(a, b) >= 50) record(path, common);
    }
  }
  checkCommon();
  return [...risks].sort();
}
