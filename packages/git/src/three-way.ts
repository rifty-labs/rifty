/**
 * The three-way merge of two commits' files, git's `merge-ort`: it reads and decides, writes nothing.
 * isomorphic-git's own reads every file as UTF-8 and keeps no conflict stages.
 *
 * Renames are not seen (backlog `shell/git-merge-renames`). Where a file stands against a directory,
 * the path is `unsupported`; with `wary`, also where a rename could change the result.
 */
import git, { type WalkerEntry } from 'isomorphic-git';
import type { GitFs } from './fs-adapter.ts';
import { type MergeLabels, isBinary, mergeLines } from './line-merge.ts';

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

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
      // git keeps an empty directory of a tree only where all three have it.
      if (!equal && oids[1] === EMPTY_TREE) entries.set(path, null);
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
  if (wary) for (const path of perhapsRenamed(sides, alike)) unsupported.add(path);
  return { entries, blobs, conflicts, unsupported: [...unsupported] };
}

const same = (a: TreeFile | undefined, b: TreeFile | undefined): boolean =>
  a?.oid === b?.oid && a?.mode === b?.mode;
const isFile = ({ mode }: TreeFile): boolean => mode === 0o100644 || mode === 0o100755;
const kindOf = ({ mode }: TreeFile): number => mode & 0o170000;
const directoriesOf = (path: string): string[] =>
  [...path.matchAll(/\//g)].map(({ index }) => path.slice(0, index));

/**
 * Files gone on both sides, if there is a new one; new files in a directory gone on the other side.
 * Without them renames make no conflict that the paths do not show.
 */
function perhapsRenamed([base, ours, theirs]: Sides, alike: string[]): string[] {
  // The same files gone and the same ones new: whatever git takes for a rename, it does so on both.
  const twins = [...new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])].every((path) =>
    base.has(path) ? ours.has(path) === theirs.has(path) : same(ours.get(path), theirs.get(path)),
  );
  if (twins) return [];
  const inside = (files: TreeFiles) => new Set([...alike, ...files.keys()].flatMap(directoriesOf));
  const added = (files: TreeFiles) => [...files.keys()].filter((path) => !base.has(path));
  const had = inside(base);
  const astray = [
    [ours, theirs],
    [theirs, ours],
  ].flatMap(([side, other]) => {
    const has = inside(other as TreeFiles);
    const lost = (path: string) => directoriesOf(path).some((at) => had.has(at) && !has.has(at));
    return added(side as TreeFiles).filter(lost);
  });
  if (added(ours).length + added(theirs).length === 0) return [];
  return [...astray, ...[...base.keys()].filter((path) => !ours.has(path) && !theirs.has(path))];
}
