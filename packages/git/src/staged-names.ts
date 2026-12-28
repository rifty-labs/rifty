import { basename } from '@riftydev/vfs/internal';
import { byBytes } from './branch.ts';
import { diffEntry } from './diff-entry.ts';
import { isBinary } from './line-count.ts';
import { pathspecMatch } from './pathspec.ts';
import type { BracketPath, ChangedName, LogOptions } from './types.ts';
import type { BlobRef } from './worktree-entry.ts';

export function blobPairs(from: BlobRef[], to: BlobRef[], paths: string[] = []) {
  const old = new Map(from.map((b) => [b.filepath, b]));
  const now = new Map(to.map((b) => [b.filepath, b]));
  const pairs = [];
  for (const filepath of [...new Set([...old.keys(), ...now.keys()])].sort(byBytes)) {
    if (paths.length && !paths.some((spec) => pathspecMatch(filepath, spec))) continue;
    const before = old.get(filepath);
    const after = now.get(filepath);
    if (before?.oid !== after?.oid || before?.mode !== after?.mode)
      pairs.push({ filepath, before, after });
  }
  return pairs;
}

export async function diffPairs(
  pairs: ReturnType<typeof blobPairs>,
  read: (oid: string) => Promise<Uint8Array>,
) {
  const side = async (blob?: BlobRef) => blob && { mode: blob.mode, bytes: await read(blob.oid) };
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

/** --follow changes the path for the next diff even if the rename itself is filtered out. */
export function logChanges(
  { follow, renames, renameEmpty, mergeDiff, select }: NonNullable<LogOptions['changes']>,
  paths: (string | BracketPath)[],
  tree: (oid: string) => Promise<BlobRef[]>,
  read: (oid: string) => Promise<Uint8Array>,
) {
  const specs = paths.map((p) => (typeof p === 'string' ? p : p.path));
  return async (
    oid: string,
    parents: string[],
    probe: (filepath: string) => Promise<[string | undefined, string | undefined]>,
  ) => {
    if (parents.length > 1 && !mergeDiff) return [];
    const filepath = specs[0];
    if (follow && filepath !== undefined) {
      const [before, after] = await probe(filepath);
      if (before === after) return [];
      // A file is mode + id, a tree just its id. Only an addition or a directory needs the whole diff.
      if (before?.includes(' ') && (!after || after.includes(' '))) {
        const status = !after ? 'D' : before.slice(0, 3) === after.slice(0, 3) ? 'M' : 'T';
        return select([{ filepath, status }], 0);
      }
    }
    const from = parents[0] ? await tree(parents[0]) : [];
    const to = await tree(oid);
    const pairs = blobPairs(from, to, specs);
    // An addition at the one path: also look for its source among files that stayed.
    const added = pairs[0]?.after;
    if (follow && pairs.length === 1 && added && added.filepath === specs[0] && !pairs[0]?.before) {
      const { files, skipped } = await stagedNames(
        blobPairs(from, [added]),
        read,
        renames === false ? 1000 : renames,
      );
      const match = files.find((f) => f.filepath === added.filepath)!;
      if (match.oldPath) {
        specs[0] = match.oldPath;
        if (to.some((b) => b.filepath === match.oldPath))
          match.status = `C${match.status.slice(1)}`;
      }
      return select([match], skipped);
    }
    const { files, skipped } = await stagedNames(pairs, read, renames, renameEmpty);
    return select(files, skipped);
  };
}
