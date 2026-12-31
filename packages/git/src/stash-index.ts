import { NotImplementedError } from '@riftydev/io';
import git, { type WalkerEntry } from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { StashRefusal } from './errors.ts';
import type { GitFs, GitStat } from './fs-adapter.ts';
import { lineDiff } from './line-diff.ts';
import { isBinary, mergeLines } from './line-merge.ts';
import { type Entry, changedPaths, same } from './switch-tree.ts';
import { NO_FILE, parentsOf } from './worktree-entry.ts';

type Repo = { fs: GitFs; gitdir: string; dir: string };
/** `stat`: of the file just written for the entry. */
type Staged = Entry & { readonly stat?: GitStat | false };
export type IndexEdits = Map<string, Staged | undefined>;
const access = (repo: Repo) => ({ fs: new FileSystem(repo.fs), gitdir: repo.gitdir, cache: {} });
const read = async (repo: Repo, { oid }: Entry) => (await git.readBlob({ ...repo, oid })).blob;

/** `--index` first applies the difference between the two parents to the current
 * index. A conflict there precedes even the first worktree write. An index that is the saved one
 * already stays; one that has it for some paths does not take their patch, as in git. */
export async function stagedEdits(
  repo: Repo,
  base: string,
  saved: string,
  kept: boolean,
): Promise<IndexEdits> {
  const delta = await changedPaths(repo, {}, base, saved);
  const whole = await changedPaths(repo, {}, undefined, saved);
  const edits: IndexEdits = new Map();
  await GitIndexManager.acquire(access(repo), async (index) => {
    if (index.unmergedPaths.length)
      throw new StashRefusal('cannot apply a stash in the middle of a merge', 1, kept);
    const current = new Map<string, Entry>(index.entries.map((e) => [e.path, e]));
    // A lost object is found before the first write.
    for (const { to } of delta.values()) if (to) await read(repo, to);
    if (current.size === whole.size && [...whole].every(([p, { to }]) => same(current.get(p), to)))
      return;
    const below = new Set([...current.keys()].flatMap(parentsOf));
    const errors: string[] = [];
    for (const [path, { from, to }] of delta) {
      const now = current.get(path);
      if (to && (below.has(path) || parentsOf(path).some((p) => current.has(p))))
        throw new NotImplementedError('git.stash.directory-replacement');
      if (now === from || same(now, from)) {
        edits.set(path, to);
        continue;
      }
      if (!from) errors.push(`error: ${path}: already exists in index`);
      else if (!now) errors.push(`error: ${path}: does not exist in index`);
      else {
        const before = await read(repo, from);
        const after = to ? await read(repo, to) : new Uint8Array();
        if (isBinary(before) || isBinary(after))
          throw new NotImplementedError('git.stash.index.binary-conflict');
        const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
        const [hunk] = lineDiff(decode(before), decode(after));
        // git applies the text of a file whose mode alone differs.
        if (
          !hunk ||
          now.oid === from.oid ||
          hunk.oldLines !== decode(before).split(/\n(?!$)/).length
        )
          throw new NotImplementedError('git.stash.index.patch');
        errors.push(
          `error: patch failed: ${path}:${hunk.oldStart}\nerror: ${path}: patch does not apply`,
        );
      }
    }
    if (errors.length)
      throw new StashRefusal(
        `${errors.join('\n')}\nerror: conflicts in index. Try without --index.`,
        1,
        kept,
      );
  });
  return edits;
}

export type Conflicts = Map<string, Entry[]>;
export async function mergeStashed(
  repo: Repo,
  path: string,
  entries: WalkerEntry[],
  conflicts: Conflicts,
) {
  const stages = await Promise.all(
    entries.map(async (e) => ({ mode: await e.mode(), oid: await e.oid() })),
  );
  const [base, one, two] = await Promise.all(stages.map((e) => read(repo, e)));
  if (!base || !one || !two || [base, one, two].some(isBinary))
    throw new NotImplementedError('git.stash.conflict');
  const { clean, bytes } = mergeLines(base, one, two, {
    ours: 'Updated upstream',
    theirs: 'Stashed changes',
  });
  if (!clean) conflicts.set(path, stages);
  return bytes;
}

/** One index write. A worktree conflict leaves the clean merges staged alongside stages 1–3. */
export async function writeStaged(repo: Repo, edits: IndexEdits, conflicts: Conflicts) {
  if (!edits.size && !conflicts.size) return;
  await GitIndexManager.acquire(access(repo), async (index) => {
    for (const [filepath, file] of edits) {
      index.delete({ filepath });
      const stages = conflicts.get(filepath);
      const insert = ({ oid, mode, stat }: Staged, stage: number) =>
        index.insert({ filepath, oid, stats: { ...(stat || NO_FILE), mode }, stage });
      if (stages) stages.forEach((f, i) => insert(f, i + 1));
      else if (file) insert(file, 0);
    }
  });
}
