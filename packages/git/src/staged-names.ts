import { basename } from '@riftydev/vfs/internal';
import { byBytes } from './branch.ts';
import { diffEntry } from './diff-entry.ts';
import { isBinary } from './line-count.ts';
import { selects } from './pathspec.ts';
import type { DiffPaths } from './types.ts';
import type { BlobRef } from './worktree-entry.ts';

export interface StagedName {
  filepath: string;
  status: string;
  oldPath?: string;
}

/** From a commit to the index, or to another commit (`toTree`). */
export function blobPairs(from: BlobRef[], to: BlobRef[], paths: DiffPaths = [], toTree = false) {
  const old = new Map(from.map((b) => [b.filepath, b]));
  const now = new Map(to.map((b) => [b.filepath, b]));
  const picked = (tree: boolean, blob?: BlobRef) =>
    blob && selects(paths, blob.filepath, blob.mode === 0o160000, tree) ? blob : undefined;
  const pairs = [];
  for (const filepath of [...new Set([...old.keys(), ...now.keys()])].sort(byBytes)) {
    const [was, is] = [old.get(filepath), now.get(filepath)];
    if (was?.oid === is?.oid && was?.mode === is?.mode) continue;
    // Beside a commit the index decides; two commits are picked from each on its own.
    if (!toTree && !picked(false, is ?? was)) continue;
    const [before, after] = [picked(true, was), toTree ? picked(true, is) : is];
    if (before || after) pairs.push({ filepath, before, after });
  }
  return pairs;
}

export async function diffPairs(
  pairs: ReturnType<typeof blobPairs>,
  read: (oid: string) => Promise<Uint8Array>,
) {
  const side = async (blob?: BlobRef) => blob && { ...blob, bytes: await read(blob.oid) };
  const entries = [];
  for (const { filepath, before, after } of pairs)
    entries.push(diffEntry(filepath, await side(before), await side(after)));
  return entries;
}

// gitdiffcore(7), measured with repeated lines, CRLF, and edits on each side of byte 64.
// Count each common span at most as often as it occurs on the less frequent side.
function spans(bytes: Uint8Array) {
  const text = !isBinary(bytes);
  const counts = new Map<string, number>();
  let span = '';
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    if (text && byte === 13 && bytes[i + 1] === 10) continue;
    span += String.fromCharCode(byte);
    if (byte === 10 || span.length === 64 || i === bytes.length - 1) {
      counts.set(span, (counts.get(span) ?? 0) + span.length);
      span = '';
    }
  }
  return { counts, size: bytes.length };
}

const regular = (b: BlobRef) => (b.mode & 0o170000) === 0o100000;
const sameName = (a: BlobRef, b: BlobRef) => basename(a.filepath) === basename(b.filepath);

export interface StagedNames {
  files: StagedName[];
  /** A larger diff.renameLimit would have let git compare all pairs. */
  skipped: number;
}

export async function stagedNames(
  pairs: ReturnType<typeof blobPairs>,
  read: (oid: string) => Promise<Uint8Array>,
  limit: number | false,
): Promise<StagedNames> {
  const deleted = new Set<BlobRef>();
  const added = new Set<BlobRef>();
  const result: StagedName[] = [];
  for (const { filepath, before, after } of pairs) {
    if (!before && after) added.add(after);
    else if (before && !after) deleted.add(before);
    else if (before && after)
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
    const choices = byId
      .get(dst.oid)
      ?.filter(
        (src) => deleted.has(src) && (src.mode === dst.mode || (regular(src) && regular(dst))),
      );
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
  async function similarity(src: BlobRef, dst: BlobRef) {
    const a = await measure(src);
    const b = await measure(dst);
    const size = Math.max(a.size, b.size);
    if (Math.min(a.size, b.size) * 2 < size) return 0;
    let bytes = 0;
    for (const [span, count] of a.counts) bytes += Math.min(count, b.counts.get(span) ?? 0);
    return (100 * bytes) / size;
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
    const score = await similarity(src, dst);
    if (score >= 75) rename(src, dst, score);
  }

  interface Match {
    src: BlobRef;
    dst: BlobRef;
    score: number;
    name: number;
  }
  const better = (a: Match, b: Match) => b.score - a.score || b.name - a.name;
  const candidates: Match[] = [];
  const skipped =
    limit > 0 && added.size * deleted.size > limit * limit ? Math.max(added.size, deleted.size) : 0;
  if (skipped) return finish(skipped);
  for (const dst of added) {
    if (!regular(dst)) continue;
    const best: Match[] = [];
    for (const src of deleted) {
      if (!regular(src)) continue;
      const score = await similarity(src, dst);
      if (score >= 50) best.push({ src, dst, score, name: Number(sameName(src, dst)) });
    }
    candidates.push(...best.sort(better).slice(0, 4));
  }
  for (const { src, dst, score } of candidates.sort(better)) {
    if (deleted.has(src) && added.has(dst)) rename(src, dst, score);
  }
  return finish(0);
}
