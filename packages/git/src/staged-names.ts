import { basename } from '@riftydev/vfs/internal';
import { byBytes } from './branch.ts';
import { changedPairs } from './changed-files.ts';
import { diffEntry } from './diff-entry.ts';
import { isBinary } from './line-count.ts';
import { selects } from './pathspec.ts';
import type { BracketPath, ChangedName, DiffPaths, LogOptions } from './types.ts';
import { type BlobRef, GITLINK } from './worktree-entry.ts';

/** From a commit to the index. The index decides, a commit is picked by the rules of trees besides. */
export function blobPairs(from: BlobRef[], to: BlobRef[], paths: DiffPaths = []) {
  const old = new Map(from.map((b) => [b.filepath, b]));
  const now = new Map(to.map((b) => [b.filepath, b]));
  const picked = (tree: boolean, blob?: BlobRef) =>
    blob && selects(paths, blob.filepath, blob.mode === GITLINK, tree) ? blob : undefined;
  const pairs = [];
  for (const filepath of [...new Set([...old.keys(), ...now.keys()])].sort(byBytes)) {
    const [was, is] = [old.get(filepath), now.get(filepath)];
    if (was?.oid === is?.oid && was?.mode === is?.mode) continue;
    if (!picked(false, is ?? was)) continue;
    const before = picked(true, was);
    if (before || is) pairs.push({ filepath, before, after: is });
  }
  return pairs;
}

/** Patches: rifty has none of a submodule. */
export async function diffPairs(
  pairs: ReturnType<typeof blobPairs>,
  read: (oid: string) => Promise<Uint8Array>,
) {
  const side = async (blob?: BlobRef) =>
    blob && blob.mode !== GITLINK ? { ...blob, bytes: await read(blob.oid) } : undefined;
  const entries = [];
  for (const pair of pairs) {
    const [before, after] = [await side(pair.before), await side(pair.after)];
    if (before || after) entries.push(diffEntry(pair.filepath, before, after));
  }
  return entries;
}

/** `HASHBASE` of git's `diffcore-delta.c`: a table has no more rows, however long the file. */
const HASHES = 107_927;
const tally = new Uint32Array(HASHES);

/** The lines of a file, in pieces of 64 bytes at most, by git's hash of them: how many bytes have each. */
export function spans(bytes: Uint8Array) {
  const text = !isBinary(bytes);
  let [one, two, length] = [0, 0, 0];
  const found: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    if (!(text && byte === 13 && bytes[i + 1] === 10)) {
      const old = one;
      one = (((one << 7) ^ (two >>> 25)) + byte) | 0;
      two = (two << 7) ^ (old >>> 25);
      length++;
      if (length < 64 && byte !== 10 && i < bytes.length - 1) continue;
      const hash = ((one + Math.imul(two, 0x61)) >>> 0) % HASHES;
      if (!tally[hash]) found.push(hash);
      tally[hash]! += length;
      [one, two, length] = [0, 0, 0];
    }
  }
  const hashes = Uint32Array.from(found).sort();
  const counts = hashes.map((hash) => tally[hash]!);
  for (const hash of found) tally[hash] = 0;
  return { hashes, counts, size: bytes.length };
}

export const farInSize = (a: number, b: number) => Math.min(a, b) * 2 < Math.max(a, b);

/** Of two files, in percent. */
export function similarity(a: ReturnType<typeof spans>, b: ReturnType<typeof spans>) {
  if (farInSize(a.size, b.size)) return 0;
  let bytes = 0;
  for (let i = 0, j = 0; i < a.hashes.length && j < b.hashes.length; ) {
    const step = a.hashes[i]! - b.hashes[j]!;
    if (step === 0) bytes += Math.min(a.counts[i]!, b.counts[j]!);
    if (step <= 0) i++;
    if (step >= 0) j++;
  }
  return (100 * bytes) / Math.max(a.size, b.size);
}

const regular = (b: BlobRef) => (b.mode & 0o170000) === 0o100000;
const sameName = (a: BlobRef, b: BlobRef) => basename(a.filepath) === basename(b.filepath);
const sameContent = (a: BlobRef, b: BlobRef) =>
  a.oid === b.oid && (a.mode === b.mode || (regular(a) && regular(b)));

interface Match {
  src: BlobRef;
  dst: BlobRef;
  score: number;
  name: number;
}
const better = (a: Match, b: Match) => b.score - a.score || b.name - a.name;

export interface StagedNames {
  files: ChangedName[];
  /** A larger diff.renameLimit would have let git compare all pairs. */
  skipped: number;
}

export async function stagedNames(
  pairs: ReturnType<typeof blobPairs>,
  read: (oid: string) => Promise<Uint8Array>,
  limit: number | false,
  renameEmpty = true,
): Promise<StagedNames> {
  const deleted = new Set<BlobRef>();
  const added = new Set<BlobRef>();
  const result: ChangedName[] = [];
  for (const { filepath, before, after } of pairs) {
    if (!before && after) added.add(after);
    else if (before && !after) {
      if (!renameEmpty && before.oid === 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391')
        result.push({ filepath, status: 'D' });
      else deleted.add(before);
    } else if (before && after)
      result.push({ filepath, status: before.mode >> 12 === after.mode >> 12 ? 'M' : 'T' });
  }
  function finish(skipped: number) {
    for (const { filepath } of deleted) result.push({ filepath, status: 'D' });
    for (const { filepath } of added) result.push({ filepath, status: 'A' });
    return { files: result.sort((a, b) => byBytes(a.filepath, b.filepath)), skipped };
  }
  if (limit === false || !added.size || !deleted.size) return finish(0);
  function rename(src: BlobRef, dst: BlobRef, score: number) {
    added.delete(dst);
    deleted.delete(src);
    result.push({
      filepath: dst.filepath,
      oldPath: src.filepath,
      status: `R${String(Math.floor(score)).padStart(3, '0')}`,
    });
  }

  const byId = new Map<string, BlobRef[]>();
  for (const src of deleted) {
    const list = byId.get(src.oid) ?? [];
    list.push(src);
    byId.set(src.oid, list);
  }
  for (const dst of added) {
    const choices = byId.get(dst.oid)?.filter((src) => deleted.has(src) && sameContent(src, dst));
    const best = choices?.find((src) => sameName(src, dst)) ?? choices?.[0];
    if (best) rename(best, dst, 100);
  }

  const cache = new Map<string, ReturnType<typeof spans>>();
  async function measure({ oid }: BlobRef) {
    const found = cache.get(oid);
    if (found) return found;
    const value = spans(await read(oid));
    cache.set(oid, value);
    return value;
  }
  function unique(files: Set<BlobRef>) {
    const names = new Map<string, BlobRef | undefined>();
    for (const file of files) {
      const name = basename(file.filepath);
      names.set(name, names.has(name) ? undefined : file);
    }
    return names;
  }
  const targets = unique(added);
  for (const [name, src] of unique(deleted)) {
    const dst = targets.get(name);
    if (!src || !dst || !regular(src) || !regular(dst)) continue;
    const score = similarity(await measure(src), await measure(dst));
    if (score >= 75) rename(src, dst, score);
  }

  const candidates: Match[] = [];
  const skipped =
    limit > 0 && added.size * deleted.size > limit * limit ? Math.max(added.size, deleted.size) : 0;
  if (skipped) return finish(skipped);
  for (const dst of added) {
    if (!regular(dst)) continue;
    const best: Match[] = [];
    for (const src of deleted) {
      if (!regular(src)) continue;
      const score = similarity(await measure(src), await measure(dst));
      if (score >= 50) best.push({ src, dst, score, name: Number(sameName(src, dst)) });
    }
    candidates.push(...best.sort(better).slice(0, 4));
  }
  for (const { src, dst, score } of candidates.sort(better)) {
    if (deleted.has(src) && added.has(dst)) rename(src, dst, score);
  }
  return finish(0);
}

/**
 * Where --follow takes an added file from, as measured: any file of the parent (`kept`: unchanged),
 * of the four most similar one that went. Past the limit only the changed are compared.
 */
async function sourceOf(
  dst: BlobRef,
  gone: BlobRef[],
  edited: BlobRef[],
  kept: BlobRef[],
  read: (oid: string) => Promise<Uint8Array>,
  limit: number,
): Promise<ChangedName> {
  const from = (src: BlobRef, score: number): ChangedName => ({
    filepath: dst.filepath,
    oldPath: src.filepath,
    status: `${gone.includes(src) ? 'R' : 'C'}${String(Math.floor(score)).padStart(3, '0')}`,
  });
  const fits = (count: number) => limit === 0 || count <= limit * limit;
  const byPath = (files: BlobRef[]) => files.sort((a, b) => byBytes(a.filepath, b.filepath));
  const changed = byPath([...gone, ...edited]);
  const all = byPath([...changed, ...kept]);
  const went = (src: BlobRef) => Number(gone.includes(src));
  const rank = (src: BlobRef) => Number(sameName(src, dst)) + went(src);
  const [exact] = all.filter((src) => sameContent(src, dst)).sort((a, b) => rank(b) - rank(a));
  if (exact) return from(exact, 100);
  if (!regular(dst)) return { filepath: dst.filepath, status: 'A' };
  const sources = fits(all.length) ? all : fits(changed.length) ? changed : [];
  const best: Match[] = [];
  const target = spans(await read(dst.oid));
  for (const src of sources) {
    if (!regular(src)) continue;
    const bytes = await read(src.oid);
    // Every file of the repository comes by: tables of all at once would not fit in memory.
    const score = farInSize(bytes.length, target.size) ? 0 : similarity(spans(bytes), target);
    const match = { src, dst, score, name: Number(sameName(src, dst)) };
    if (best.length < 4) {
      best.push(match);
      continue;
    }
    // The first of the least similar makes room.
    const least = best.reduce((a, b) => (better(a, b) < 0 ? b : a));
    if (better(match, least) < 0) best[best.indexOf(least)] = match;
  }
  const [first] = best
    .filter(({ score }) => score >= 50)
    .sort((a, b) => went(b.src) - went(a.src) || better(a, b));
  return first ? from(first.src, first.score) : { filepath: dst.filepath, status: 'A' };
}

/** `look`: what a commit has at a path, of a file its mode and id. */
export function logChanges(
  { follow, renames, renameEmpty, mergeDiff, select }: NonNullable<LogOptions['changes']>,
  paths: (string | BracketPath)[],
  repo: Parameters<typeof changedPairs>[0],
  read: (oid: string) => Promise<Uint8Array>,
) {
  const specs = paths.map((p) => (typeof p === 'string' ? p : p.path));
  /** The path --follow is at, by commit: each side of a merge has its own. */
  const at = new Map<string, string>();
  /** Goes on past a commit --skip or --no-merges left out. */
  let last = specs[0] ?? '';
  return async (
    oid: string,
    parents: string[],
    look: (oid: string, filepath: string) => Promise<string | undefined>,
  ) => {
    const hidden = parents.length > 1 && !mergeDiff;
    if (hidden && !follow) return [];
    const own = follow ? (at.get(oid) ?? last) : '';
    last = own;
    let shown: ChangedName[] = [];
    for (const [n, parent] of (parents.length ? parents : [undefined]).entries()) {
      const isShown = n === 0 && !hidden;
      if (!isShown && !follow) break;
      // As measured: past a merge that is listed the second side goes on from the name on the first.
      const path = hidden ? own : last;
      const now = await look(oid, path);
      const before = parent && (await look(parent, path));
      if (parent) at.set(parent, path);
      if (follow && parent && before === undefined && now?.includes(' ')) {
        const [mode, id] = now.split(' ') as [string, string];
        const pairs = await changedPairs(repo, parent, oid, []);
        const gone = pairs.flatMap((p) => (p.before && !p.after ? [p.before] : []));
        const edited = pairs.flatMap((p) => (p.before && p.after ? [p.before] : []));
        const changed = new Set(pairs.map((p) => p.filepath));
        const kept = (await changedPairs(repo, undefined, parent, []))
          .map((f) => f.after!)
          .filter((f) => !changed.has(f.filepath));
        const added = { filepath: path, oid: id, mode: Number.parseInt(mode, 8) };
        const limit = renames === false ? 1000 : renames;
        const match = await sourceOf(added, gone, edited, kept, read, limit);
        const source = match.oldPath ?? path;
        at.set(parent, source);
        if (isShown) {
          last = source;
          shown = select([match], 0);
        }
      } else if (isShown && before !== now) {
        const pairs = await changedPairs(repo, parent, oid, follow ? [path] : specs);
        const { files, skipped } = await stagedNames(pairs, read, renames, renameEmpty);
        shown = select(files, skipped);
      }
    }
    return shown;
  };
}
