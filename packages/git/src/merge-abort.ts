/** git merge --abort resets unmerged paths and staged changes, leaving other work alone. */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { assertWholeIndex, holding } from './commit-tree.ts';
import { MergeStoppedError } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { pendingOperation } from './merge-state.ts';
import type { MergeRepo } from './merge.ts';
import { readHead } from './refs.ts';
import { gitdirOf, tracksFileMode } from './repo-config.ts';
import { type IndexEdits, writeStaged } from './stash-index.ts';
import { type Entry, changedPaths, insideOf, same } from './switch-tree.ts';
import { GITLINK, entryAt, placeEntry, removeEntries, worktreeMode } from './worktree-entry.ts';

interface Image {
  bytes: Uint8Array;
  mode: number;
  permissions?: number;
}

function blocked(why: string): never {
  throw new MergeStoppedError(
    'operation',
    `error: ${why}\nfatal: Could not reset index file to revision 'HEAD'.`,
  );
}

export async function abortMerge(repo: MergeRepo, recovery: GitFs, cwd?: string) {
  const state = await pendingOperation(repo, 'merge');
  if (state?.kind !== 'merge')
    throw new MergeStoppedError('refused', 'There is no merge to abort (MERGE_HEAD missing).');
  const { fs, dir } = repo;
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  const { oid } = await readHead(repo);
  if (!oid) throw new NotImplementedError('git.merge.abort.unborn');
  await repo.preflight([oid]);
  const abs = (path: string) => joinPath(dir, path);
  const indexFile = joinPath(gitdir, 'index');
  const files = ['index', 'ORIG_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'AUTO_MERGE', state.head];
  const saved = new Map<string, Uint8Array>();
  for (const name of files) {
    const path = joinPath(gitdir, name);
    const stat = await io.lstat(path).catch(absentOnProbe);
    if (!stat) continue;
    if (!stat.isFile()) throw new NotImplementedError('git.merge.abort.state', name);
    saved.set(name, (await io.readFile(path)) as Uint8Array);
  }
  const original = saved.get('index');
  if (!original) throw new NotImplementedError('git.merge.abort.index');
  assertWholeIndex(original);
  const index = holding(fs, indexFile);
  const staged = new Map<string, Entry>();
  const unmerged = new Set<string>();
  await GitIndexManager.acquire(
    { fs: new FileSystem(index.fs), gitdir, cache: {} },
    async (idx) => {
      for (const entry of idx.entries) staged.set(entry.path, entry);
      for (const path of idx.unmergedPaths) unmerged.add(path);
    },
  );
  const cache = {};
  const tree = await changedPaths(repo, cache, undefined, oid);
  const track = await tracksFileMode(fs, dir);
  const edits: IndexEdits = new Map();
  const before = new Map<string, Image>();
  const after = new Map<string, Image>();
  for (const path of new Set([...tree.keys(), ...staged.keys(), ...unmerged])) {
    const now = staged.get(path);
    const target = tree.get(path)?.to;
    if (!unmerged.has(path) && same(now, target)) continue;
    if (
      path
        .split('/')
        .some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
    )
      throw new NotImplementedError('git.merge.abort.path', path);
    if (now?.mode === GITLINK || target?.mode === GITLINK)
      throw new NotImplementedError('git.merge.abort.submodule', path);
    const { stat, above } = await entryAt(io, abs, path);
    if (above || (stat !== false && stat.isDirectory()))
      throw new NotImplementedError('git.merge.abort.directory', path);
    if (stat) {
      const mode = stat.isSymbolicLink() ? 0o120000 : worktreeMode(stat.mode, now?.mode, track);
      const bytes = stat.isSymbolicLink()
        ? new TextEncoder().encode(await io.readlink(abs(path)))
        : ((await io.readFile(abs(path))) as Uint8Array);
      if (!unmerged.has(path)) {
        if (!now) blocked(`Untracked working tree file '${path}' would be overwritten by merge.`);
        if (mode !== now.mode || (await git.hashBlob({ object: bytes })).oid !== now.oid)
          blocked(`Entry '${path}' not uptodate. Cannot merge.`);
      }
      before.set(path, {
        mode: stat.isSymbolicLink() ? 0o120000 : worktreeMode(stat.mode, undefined, true),
        bytes,
        permissions: stat.mode & 0o777,
      });
    }
    edits.set(path, target);
    if (target) {
      const { blob } = await git.readBlob({ fs, dir, cache, oid: target.oid });
      after.set(path, { mode: target.mode, bytes: blob });
    }
  }
  await writeStaged({ fs: index.fs, dir, gitdir }, edits, new Map());
  const prepared = index.held();
  if (edits.size && !prepared) throw new Error('could not prepare the index for merge --abort');

  const undo: [string, () => Promise<void>][] = [];
  // A failed read latches on the operation's fs. Only put back bytes saved before it.
  const restore = recovery.promises;
  const metadata = async (name: string, bytes?: Uint8Array) => {
    const path = joinPath(gitdir, name);
    const old = saved.get(name);
    if (!bytes && !old) return;
    undo.push([
      path,
      async () => {
        if (old) await restore.writeFile(path, old);
        else await restore.unlink(path).catch(absentOnProbe);
      },
    ]);
    if (bytes) await io.writeFile(path, bytes);
    else await io.unlink(path);
  };
  const kept = { cwd: insideOf(dir, cwd) };
  try {
    for (const [path] of edits) {
      const was = before.get(path);
      const next = after.get(path);
      undo.push([
        abs(path),
        async () => {
          if (!was) return removeEntries(restore, abs, [path], kept);
          await placeEntry(restore, abs, path, was.mode, was.bytes, true);
          if (was.mode !== 0o120000 && was.permissions !== undefined)
            await restore.chmod(abs(path), was.permissions);
        },
      ]);
      if (next) await placeEntry(io, abs, path, next.mode, next.bytes, true);
      else await removeEntries(io, abs, [path], kept);
    }
    if (prepared) await metadata('index', prepared);
    await metadata('ORIG_HEAD', new TextEncoder().encode(`${oid}\n`));
    for (const name of files.slice(2)) await metadata(name);
  } catch (error) {
    const failed: string[] = [];
    for (const [path, apply] of undo.reverse()) {
      try {
        await apply();
      } catch {
        failed.push(path);
      }
    }
    const why = failed.length ? `; rollback failed at ${failed.join(', ')}` : '';
    throw new Error(`merge --abort failed at ${undo[0]?.[0]}: ${error}${why}`, { cause: error });
  }
}
