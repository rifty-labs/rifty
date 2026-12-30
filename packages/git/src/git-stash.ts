import { NotImplementedError } from '@riftydev/io';
import { basename } from '@riftydev/vfs/internal';
import git, { type TreeEntry, type WalkerEntry, type WalkerIterate } from 'isomorphic-git';
import { GitStashManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { StashRefusal, isGitNotFound } from './errors.ts';
import { isDiskFailure } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { IgnoreRules } from './ignore-rules.ts';
import { type StashAuthor, withShownConfig } from './isomorphic-config.ts';
import { LineEnds } from './line-ends.ts';
import { gitdirOf, tracksFileMode } from './repo-config.ts';
import {
  type Conflicts,
  type IndexEdits,
  mergeStashed,
  stagedEdits,
  writeStaged,
} from './stash-index.ts';
import { clearStashes, dropStash, listStashes, logStash, mendStashLog } from './stash-log.ts';
import { stashWrites, syncRestored, syncStash } from './stash-sync.ts';
import type { GitIdentity, StashOp } from './types.ts';
import {
  parentsOf,
  placeEntry,
  removeEntries,
  removeFile,
  worktreeMode,
} from './worktree-entry.ts';

type Entry = WalkerEntry | null | undefined;
async function same(a: Entry, b: Entry, track = true) {
  if (!a || !b) return !a && !b;
  const mode = await a.mode();
  return mode === worktreeMode(await b.mode(), mode, track) && (await a.oid()) === (await b.oid());
}

/** The file as git reads it into a blob ({@link LineEnds.toGit}); `stage`: its index entry. */
function asStored(ends: LineEnds, path: string, work: Entry, stage: Entry): Entry {
  if (!work) return work;
  const isFile = async () => (await work.type()) === 'blob' && (await work.mode()) !== 0o120000;
  const stored = once(async () => {
    const bytes = (await work.content()) || undefined;
    return bytes && (await isFile()) ? ends.toGit(path, bytes) : bytes;
  });
  return {
    type: () => work.type(),
    mode: () => work.mode(),
    stat: () => work.stat(),
    content: stored,
    oid: once(async () => {
      const raw = await work.oid();
      if (!(await isFile())) return raw;
      // Not read again where the index has it unchanged, or byte for byte.
      if (stage && (await stage.type()) === 'blob' && raw === (await stage.oid())) return raw;
      const kept = await stored();
      return !kept || kept === (await work.content())
        ? raw
        : (await git.hashBlob({ object: kept })).oid;
    }),
  };
}

function once<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => {
    made ??= make();
    return made;
  };
}

// Walk only tracked names. Settle each child before another can fail the operation.
const iterate: WalkerIterate = async (walk, children) => {
  const results = [];
  for (const row of children) if (row[0] || row[1]) results.push(await walk(row));
  return results;
};

interface Edit {
  path: string;
  target?: { oid: string; mode: number; bytes: Uint8Array };
  index: boolean;
}

/** isomorphic-git's stash discards modes and filters tracked paths by .gitignore.
 * Save Git's two trees with their actual modes.
 * `fs` shows isomorphic-git its config ({@link withShownConfig}), `fileFs` has the file itself. */
export async function stashChanges(
  fileFs: GitFs,
  dir: string,
  {
    op,
    message,
    ref,
    author,
    index: restoreIndex,
  }: {
    op: StashOp;
    message?: string | undefined;
    ref?: number | string | undefined;
    author?: StashAuthor | undefined;
    index?: boolean | undefined;
  },
  abs: (path: string) => string,
  preflight: (refs: string[]) => Promise<void>,
) {
  if (restoreIndex && op !== 'apply' && op !== 'pop')
    throw new NotImplementedError(`git.stash.${op}.index`);
  const numeric = op !== 'store' && typeof ref === 'string' && /^\d+$/.test(ref);
  const refIdx = typeof ref === 'number' || numeric ? Number(ref) : undefined;
  const name = numeric ? 'refs/stash' : 'stash';
  const logRepo = { fs: fileFs, dir, gitdir: await gitdirOf(fileFs, dir) };
  if (op === 'list') return listStashes(logRepo);
  if (op === 'clear') {
    await clearStashes(logRepo);
    return;
  }
  // isomorphic-git reads the files as they are: `ends` converts them.
  const fs = stashWrites(withShownConfig(fileFs, dir, author, true));
  const io = fs.promises;
  const repo = { ...logRepo, fs };
  const manager = new GitStashManager({ ...repo, fs: new FileSystem(fs) });
  await mendStashLog(repo);
  const track = await tracksFileMode(fileFs, dir);
  const edits: Edit[] = [];
  let staged: IndexEdits = new Map();
  const conflicts: Conflicts = new Map();
  const plan = async (path: string, target: Entry, index: boolean, mode?: number) => {
    if (!target) {
      edits.push({ path, index });
      return;
    }
    const oid = await target.oid();
    const { blob: bytes } = await git.readBlob({ ...repo, oid });
    edits.push({ path, index, target: { mode: mode ?? (await target.mode()), oid, bytes } });
  };
  const emptyDirs: string[] = [];
  // Each file written is converted as the index will have it: with the edits in.
  const pending = (path: string) => {
    const edit = new Map(edits.map((edit) => [edit.path, edit])).get(path);
    return edit && (edit.target?.bytes ?? null);
  };
  const lineEnds = once(() => LineEnds.open(fileFs, dir, repo.gitdir, { pending }));
  let saved: string | undefined;
  /** What was restored is saved first; then pop and drop let the entry go. */
  let retire = async () => {};
  if (op === 'push' || op === 'create') {
    const head = await git.resolveRef({ ...repo, ref: 'HEAD' }).catch((error) => {
      if (isGitNotFound(error)) throw new StashRefusal('You do not have the initial commit yet');
      throw error;
    });
    if (op === 'push') await preflight([head]);
    const ends = await lineEnds();
    const branch = (await git.currentBranch(repo)) || '(no branch)';
    const { commit } = await git.readCommit({ ...repo, oid: head });
    const summary = `${branch}: ${head.slice(0, 7)} ${commit.message.split('\n')[0]}`;
    const root: TreeEntry = await git.walk({
      ...repo,
      trees: [git.TREE({ ref: head }), git.STAGE(), git.WORKDIR({ refresh: false })],
      iterate,
      map: async (path, [base, stage, file]) => {
        const work = asStored(ends, path, file, stage);
        if ((await base?.type()) === 'tree' || (await stage?.type()) === 'tree') {
          for (const entry of [base, stage, work])
            if (entry && (await entry.type()) !== 'tree')
              throw new NotImplementedError('git.stash.directory-replacement');
          return path;
        }
        if ((await work?.type()) === 'tree')
          throw new NotImplementedError('git.stash.directory-replacement');
        const matchesIndex = await same(stage, work, track);
        if (!matchesIndex || !(await same(base, stage))) await plan(path, base, true);
        // A new index entry has no HEAD deletion to overlay when missing on disk.
        const source = work ?? (base ? undefined : stage);
        if (!source) return null;
        const blob = !matchesIndex && work ? await work.content() : undefined;
        const oid = blob ? await git.writeBlob({ ...repo, blob }) : await source.oid();
        const mode = worktreeMode(await source.mode(), await stage?.mode(), track);
        return { path: basename(path), type: 'blob', mode: mode.toString(8), oid };
      },
      reduce: async (parent: string | TreeEntry, tree: TreeEntry[]) => {
        if (typeof parent !== 'string') return parent;
        if (parent !== '.' && !tree.length) return;
        return {
          path: basename(parent),
          type: 'tree',
          mode: '040000',
          oid: await git.writeTree({ ...repo, tree }),
        };
      },
    });
    if (!edits.length) return;
    const index = await git.commit({
      ...repo,
      noUpdateBranch: true,
      parent: [head],
      message: `index on ${summary}`,
    });
    const subject = message ? `On ${branch}: ${message}` : `WIP on ${summary}`;
    saved = await manager.writeStashCommit({
      tree: root.oid,
      parent: [head, index],
      message: subject,
    });
    await syncStash(repo, saved, head, index);
    if (op === 'create') return saved;
    await logStash(logRepo, saved, subject);
  } else {
    const entries = await manager.readStashReflogs({});
    if (op === 'store' && typeof ref !== 'string')
      throw new StashRefusal('"git stash store" requires one <commit> argument');
    let oid: string | undefined;
    if (typeof ref === 'string' && !numeric) {
      if (op !== 'store' && op !== 'apply') throw new StashRefusal('Not a stash reference');
      try {
        if (!/^[0-9a-f]{4,40}$/i.test(ref))
          throw new StashRefusal(`Cannot update refs/stash with ${ref}`);
        oid = await git.expandOid({ ...repo, oid: ref.toLowerCase() });
      } catch (error) {
        if (!isGitNotFound(error)) throw error;
        throw new StashRefusal(
          op === 'apply'
            ? `error: ${ref} is not a valid reference`
            : `Cannot update refs/stash with ${ref}`,
        );
      }
    } else {
      if (!entries.length)
        throw new StashRefusal(
          refIdx === undefined
            ? 'No stash entries found.'
            : `error: ${name}@{${refIdx}} is not a valid reference`,
        );
      if ((refIdx ?? 0) >= entries.length)
        throw new StashRefusal(`fatal: log for '${name}' only has ${entries.length} entries`, 128);
      oid = entries[refIdx ?? 0]?.split(' ')[1];
    }
    if (!oid) throw new StashRefusal('No stash entries found.');
    const { commit } = await git.readCommit({ ...repo, oid });
    retire = async () => {
      // drop is asked for: a stash that has lost objects goes too, only a disk failure stops it.
      await syncRestored(repo, abs, oid, commit.parent).catch((error) => {
        if (op !== 'drop' || isDiskFailure(error)) throw error;
      });
      if (op !== 'apply' && !conflicts.size) await dropStash(logRepo, refIdx ?? 0, oid);
    };
    if (op === 'drop') {
      await retire();
      return;
    }

    const [parent, second] = commit.parent;
    if (!parent || !second)
      throw new StashRefusal(`fatal: '${ref}' is not a stash-like commit`, 128);
    if (op === 'store') {
      const by = author && 'timestamp' in author ? (author as GitIdentity) : undefined;
      await syncStash(repo, oid, parent, second);
      await logStash(logRepo, oid, message ?? 'Created via "git stash store".', by);
      return;
    }
    await preflight([oid, ...commit.parent]);
    // The previous writer omits ignored paths and flattens modes. Its own
    // reader compares blob IDs instead of treating the tree as a full snapshot.
    const marker = (await git.readCommit({ ...repo, oid: second })).commit.message;
    if (/^stash-(Index|WorkDir): WIP on /.test(marker)) {
      if (restoreIndex || (typeof ref === 'string' && !numeric))
        throw new NotImplementedError('git.stash.legacy-index');
      // It looks for the ref in a file of its own, which `git gc` puts away.
      await manager.writeStashRef(entries[0].split(' ')[1]);
      const itsFs = stashWrites(withShownConfig(fileFs, dir, author));
      await git.stash({ ...repo, fs: itsFs, op: 'apply', refIdx });
      await retire();
      return;
    }
    if (commit.parent.length !== 2 || !marker.startsWith('index on '))
      throw new StashRefusal('Cannot safely apply an unrecognized stash format.');
    if (restoreIndex) staged = await stagedEdits(repo, parent, second, op === 'pop');
    const ends = await lineEnds();
    const rules = new IgnoreRules({ ...repo, fs: fileFs });
    const deletedByBoth = new Set<string>();
    const stagedDirs = new Set([...staged.keys()].flatMap(parentsOf));
    const stale: string[] = [];
    const dirty: string[] = [];
    const untracked: string[] = [];
    const directories: string[] = [];
    await git.walk({
      ...repo,
      trees: [
        git.TREE({ ref: parent }),
        git.TREE({ ref: oid }),
        git.STAGE(),
        git.WORKDIR({ refresh: false }),
      ],
      iterate,
      map: async (path, [base, target, index, file]) => {
        if (path === '.') return;
        const work = asStored(ends, path, file, index);
        if (await same(base, target)) {
          if (stagedDirs.has(path)) return;
          if (staged.has(path) && index && work && !(await same(index, work, track)))
            stale.push(path);
          return null;
        }
        if ((await base?.type()) === 'tree' || (await target?.type()) === 'tree') {
          for (const entry of [base, target, index])
            if (entry && (await entry.type()) !== 'tree')
              throw new NotImplementedError('git.stash.conflict');
          if (work && (await work.type()) !== 'tree') {
            (index ? dirty : untracked).push(path);
            return null;
          }
          return;
        }
        if (base && !target && !index) deletedByBoth.add(await base.oid());
        if (await same(target, index)) return null;
        let merged: Uint8Array | undefined;
        let source = target;
        let mode = await target?.mode();
        if (!(await same(base, index))) {
          // Independent content and executable-bit edits merge without a text merge.
          if (
            !base ||
            !index ||
            (await index.type()) !== 'blob' ||
            !target ||
            [await base.mode(), await index.mode(), mode].includes(0o120000)
          ) {
            if (
              (await index?.type()) === 'blob' &&
              (await work?.type()) === 'blob' &&
              !(await same(index, work, track))
            ) {
              dirty.push(path);
              return null;
            }
            throw new NotImplementedError('git.stash.conflict');
          }
          if ((await base.oid()) === (await target.oid())) source = index;
          else if (
            (await base.oid()) !== (await index.oid()) &&
            (await index.oid()) !== (await target.oid())
          ) {
            if (!restoreIndex) throw new NotImplementedError('git.stash.conflict');
            merged = await mergeStashed(repo, path, [base, index, target], conflicts);
          }
          if (mode === (await base.mode())) mode = await index.mode();
          if (mode === (await index.mode()) && (await source?.oid()) === (await index.oid()))
            return null;
        }
        if (work && !(await same(index, work, track))) {
          if (index) dirty.push(path);
          else if ((await work.type()) === 'tree') {
            if ((await io.readdir(abs(path))).length) directories.push(path);
            else emptyDirs.push(path);
          } else if (!(await rules.cover(path, false))) untracked.push(path);
        }
        if (merged && mode !== undefined) {
          const oid = await git.writeBlob({ ...repo, blob: merged });
          edits.push({ path, index: false, target: { oid, mode, bytes: merged } });
        } else await plan(path, source, !base, mode);
        return null;
      },
    });
    // An apparent shared deletion can be a rename/delete or rename/rename conflict.
    // The index destination may be outside every subtree changed by the stash.
    if (deletedByBoth.size) {
      await git.walk({
        ...repo,
        trees: [git.STAGE(), git.TREE({ ref: oid }), git.TREE({ ref: parent })],
        iterate,
        map: async (_, [index, target, base]) => {
          if (base || (target && index)) return;
          const added = target ?? index;
          if (added && (await added.type()) === 'blob' && deletedByBoth.has(await added.oid()))
            throw new NotImplementedError('git.stash.conflict');
        },
      });
    }
    const errors: string[] = [];
    const names = (paths: string[]) => paths.sort().join('\n\t');
    if (dirty.length)
      errors.push(
        `error: Your local changes to the following files would be overwritten by merge:\n\t${names(dirty)}\nPlease commit your changes or stash them before you merge.`,
      );
    if (directories.length)
      errors.push(
        `error: Updating the following directories would lose untracked files in them:\n\t${names(directories)}\n`,
      );
    if (untracked.length)
      errors.push(
        `error: The following untracked working tree files would be overwritten by merge:\n\t${names(untracked)}\nPlease move or remove them before you merge.`,
      );
    if (errors.length)
      throw new StashRefusal(
        `${errors.join('\n')}\nAborting${restoreIndex ? '\nIndex was not unstashed.' : ''}`,
        1,
        op === 'pop',
      );
    // The file and its staged version part ways: git does not take the index back over that.
    if (stale.length && !conflicts.size)
      throw new StashRefusal(
        `error: Entry '${stale.sort()[0]}' not uptodate. Cannot merge.`,
        1,
        op === 'pop',
      );
  }

  if (conflicts.size) staged.clear();
  await removeEntries(io, abs, [], { directories: emptyDirs });
  for (const { path, target, index } of edits) {
    const file = target && (target.mode === 0o100644 || target.mode === 0o100755);
    const bytes = file ? await (await lineEnds()).toWorktree(path, target.bytes) : target?.bytes;
    if (target) await placeEntry(io, abs, path, target.mode, bytes);
    else await removeFile(io, abs, path);
    if ((index && !restoreIndex) || conflicts.size) staged.set(path, target);
  }
  await writeStaged(repo, staged, conflicts);
  await retire();
  if (conflicts.size) throw new StashRefusal('Index was not unstashed.', 1, op === 'pop');
  return saved;
}
