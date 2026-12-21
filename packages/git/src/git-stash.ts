import { NotImplementedError } from '@riftydev/io';
import { basename, joinPath } from '@riftydev/vfs/internal';
import ignore from 'ignore';
import git, { type TreeEntry, type WalkerEntry, type WalkerIterate } from 'isomorphic-git';
import { GitStashManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { StashRefusal, isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { planWorktreeChanges, writeWorktreeEntry } from './worktree-entry.ts';

type Entry = WalkerEntry | null | undefined;
async function same(a: Entry, b: Entry) {
  if (!a || !b) return !a && !b;
  return (await a.mode()) === (await b.mode()) && (await a.oid()) === (await b.oid());
}

// Walk only tracked names. Settle each child before another can fail the operation.
const iterate: WalkerIterate = async (walk, children) => {
  const results = [];
  for (const row of children) if (row[0] || row[1]) results.push(await walk(row));
  return results;
};

// git.isIgnored always folds case. An overwrite needs the repository's actual rule.
async function ignoredCollision(repo: { fs: GitFs; dir: string; gitdir: string }, path: string) {
  const ignorecase = Boolean(await git.getConfig({ ...repo, path: 'core.ignorecase' }));
  const parts = path.split('/');
  const scopes = [];
  let dir = repo.dir;
  for (const [i, name] of parts.entries()) {
    const rules = await repo.fs.promises
      .readFile(joinPath(dir, '.gitignore'), 'utf8')
      .catch(absentOnProbe);
    if (rules) scopes.push({ start: i, matcher: ignore({ ignorecase }).add(String(rules)) });
    const directory = i < parts.length - 1;
    let ignored = false;
    for (const { start, matcher } of scopes) {
      const relative = parts.slice(start, i + 1).join('/') + (directory ? '/' : '');
      const match = matcher.test(relative);
      if (match.ignored || match.unignored) ignored = match.ignored;
      // A deeper rule can re-include this directory. Don't let this scope
      // independently prune it again while testing the next component.
      if (directory && match.ignored) matcher.add(`!${'/*'.repeat(i - start + 1)}/`);
    }
    if (ignored) return true;
    dir = joinPath(dir, name);
  }
  return false;
}

interface Edit {
  path: string;
  target?: { oid: string; mode: number; bytes: Uint8Array };
  index: boolean;
}

/** isomorphic-git's stash discards modes and filters tracked paths by .gitignore.
 * Keep its ref/reflog format but save Git's two trees with their actual modes. */
export async function stashChanges(
  fs: GitFs,
  dir: string,
  op: 'create' | 'push' | 'apply' | 'pop' | 'drop',
  message: string | undefined,
  refIdx: number | undefined,
  abs: (path: string) => string,
  preflight: (refs: string[]) => Promise<void>,
  ensureParentDirs: (path: string) => Promise<void>,
) {
  const io = fs.promises;
  // The adapter resolves relative gitdir pointers against the physical worktree.
  const dotgit = joinPath(dir, '.git');
  const gitdir = (await io.stat(dotgit)).isFile()
    ? String(await io.readFile(dotgit, 'utf8')).slice('gitdir: '.length)
    : dotgit;
  const repo = { fs, dir, gitdir };
  const manager = new GitStashManager({ ...repo, fs: new FileSystem(fs) });
  const edits: Edit[] = [];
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
  let saved: string | undefined;
  if (op === 'push' || op === 'create') {
    const head = await git.resolveRef({ ...repo, ref: 'HEAD' }).catch((error) => {
      if (isGitNotFound(error)) throw new StashRefusal('You do not have the initial commit yet');
      throw error;
    });
    if (op === 'push') await preflight([head]);
    const branch = (await git.currentBranch(repo)) || 'HEAD';
    const { commit } = await git.readCommit({ ...repo, oid: head });
    const summary = `${branch}: ${head.slice(0, 7)} ${commit.message.split('\n')[0]}`;
    const root: TreeEntry = await git.walk({
      ...repo,
      trees: [git.TREE({ ref: head }), git.STAGE(), git.WORKDIR({ refresh: false })],
      iterate,
      map: async (path, [base, stage, work]) => {
        if ((await base?.type()) === 'tree' || (await stage?.type()) === 'tree') {
          for (const entry of [base, stage, work])
            if (entry && (await entry.type()) !== 'tree')
              throw new NotImplementedError('git.stash.directory-replacement');
          return path;
        }
        if ((await work?.type()) === 'tree')
          throw new NotImplementedError('git.stash.directory-replacement');
        const matchesIndex = await same(stage, work);
        if (!matchesIndex || !(await same(base, stage))) await plan(path, base, true);
        // A new index entry has no HEAD deletion to overlay when missing on disk.
        const source = work ?? (base ? undefined : stage);
        if (!source) return null;
        const blob = !matchesIndex && work ? await work.content() : undefined;
        const oid = blob ? await git.writeBlob({ ...repo, blob }) : await source.oid();
        return { path: basename(path), type: 'blob', mode: (await source.mode()).toString(8), oid };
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
    if (op === 'create') return saved;
    await manager.writeStashRef(saved);
    await manager.writeStashReflogEntry({ stashCommit: saved, message: subject });
  } else {
    const entries = await manager.readStashReflogs({});
    if (!entries.length)
      throw new StashRefusal(
        refIdx === undefined
          ? 'No stash entries found.'
          : `error: stash@{${refIdx}} is not a valid reference`,
      );
    if ((refIdx ?? 0) >= entries.length)
      throw new StashRefusal(`fatal: log for 'stash' only has ${entries.length} entries`, 128);
    if (op === 'drop') {
      await git.stash({ ...repo, op, refIdx });
      return;
    }
    const oid = await manager.getStashSHA(refIdx ?? 0, entries);
    if (!oid) throw new StashRefusal('No stash entries found.');
    const { commit } = await git.readCommit({ ...repo, oid });
    await preflight([oid, ...commit.parent]);
    const [parent, second] = commit.parent;
    if (!parent || !second) throw new StashRefusal('Not a stash-like commit');
    // The previous writer omits ignored paths and flattens modes. Its own
    // reader compares blob IDs instead of treating the tree as a full snapshot.
    const marker = (await git.readCommit({ ...repo, oid: second })).commit.message;
    if (/^stash-(Index|WorkDir): WIP on /.test(marker)) {
      await git.stash({ ...repo, op, refIdx });
      return;
    }
    if (commit.parent.length !== 2 || !marker.startsWith('index on '))
      throw new StashRefusal('Cannot safely apply an unrecognized stash format.');
    const deletedByBoth = new Set<string>();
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
      map: async (path, [base, target, index, work]) => {
        if (path === '.') return;
        if (await same(base, target)) return null;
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
          )
            throw new NotImplementedError('git.stash.conflict');
          if ((await base.oid()) === (await target.oid())) source = index;
          else if (
            (await base.oid()) !== (await index.oid()) &&
            (await index.oid()) !== (await target.oid())
          )
            throw new NotImplementedError('git.stash.conflict');
          if (mode === (await base.mode())) mode = await index.mode();
          if (mode === (await index.mode()) && (await source?.oid()) === (await index.oid()))
            return null;
        }
        if (work && !(await same(work, index))) {
          if (index) dirty.push(path);
          else if ((await work.type()) === 'tree') {
            if ((await io.readdir(abs(path))).length) directories.push(path);
            else emptyDirs.push(path);
          } else if (!(await ignoredCollision(repo, path))) untracked.push(path);
        }
        await plan(path, source, !base, mode);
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
    if (errors.length) throw new StashRefusal(`${errors.join('\n')}\nAborting`, 1, op === 'pop');
  }

  const removed = edits.filter((edit) => !edit.target).map((edit) => edit.path);
  const { unlink } = await planWorktreeChanges(io, abs, new Set(), removed);
  for (const path of emptyDirs) await io.rmdir(abs(path));
  for (const { path, target, index } of edits) {
    const at = abs(path);
    if (target) {
      await ensureParentDirs(path);
      await writeWorktreeEntry(io, at, target.mode, target.bytes);
      if (index) {
        const { oid, mode } = target;
        await git.updateIndex({ ...repo, filepath: path, add: true, oid, mode });
      }
    } else {
      if (unlink.has(path)) await io.unlink(at);
      if (index) await git.remove({ ...repo, filepath: path });
    }
  }
  if (op === 'pop') await git.stash({ ...repo, op: 'drop', refIdx });
  return saved;
}
