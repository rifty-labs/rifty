/**
 * The files' half of `git checkout` / `git switch`: git's two-tree merge (`unpack-trees.c`,
 * `twoway_merge`) of the commit left and the commit entered over the index and the worktree.
 *
 * The rule: a path is written or removed only where the index has what the commit left has (or
 * nothing, as it does) and the disk has what the index has, nothing, or a file the ignore rules
 * cover; any other path refuses the whole switch before the first write, and `-f` lifts all of
 * this except for the caller's own directory.
 * isomorphic-git's own checkout compares only the
 * index with the target: a staged edit is overwritten, a file that became a directory fails midway.
 */
import { joinPath } from '@riftydev/vfs/internal';
import git, { type WalkerEntry } from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { CheckoutConflictError, type CheckoutRefusal, UnmergedIndexError } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { ignoredCollision } from './ignored-collision.ts';
import { writeWorktreeEntry } from './worktree-entry.ts';

interface Entry {
  readonly oid: string;
  readonly mode: number;
}
interface Change {
  from?: Entry;
  to?: Entry;
}

export interface SwitchTreeInput {
  readonly fs: GitFs;
  readonly dir: string;
  /** Commit left; none on an unborn branch. */
  readonly from: string | undefined;
  readonly to: string;
  /** `-f`: the target's files replace whatever is there. */
  readonly force: boolean;
  /** Repo-relative directory of the caller: git keeps it when it empties. */
  readonly cwd: string | undefined;
}

const GITLINK = 0o160000;
const same = (a: Entry | undefined, b: Entry | undefined): boolean =>
  a !== undefined && b !== undefined && a.oid === b.oid && a.mode === b.mode;
const parentsOf = (path: string): string[] =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, i, parts) => parts.slice(0, i + 1).join('/'));

/** Paths whose entry differs between the two commits. */
async function changedPaths(
  { fs, dir }: SwitchTreeInput,
  cache: object,
  from: string | undefined,
  to: string,
): Promise<Map<string, Change>> {
  const changes = new Map<string, Change>();
  const leaf = async (entry: WalkerEntry | null | undefined): Promise<Entry | undefined> =>
    entry && (await entry.type()) !== 'tree'
      ? { oid: await entry.oid(), mode: await entry.mode() }
      : undefined;
  await git.walk({
    fs,
    dir,
    cache,
    trees: [git.TREE({ ref: to }), ...(from === undefined ? [] : [git.TREE({ ref: from })])],
    map: async (path, [target, source]) => {
      if (path === '.') return;
      // An equal subtree is not entered.
      if (source && target && (await source.oid()) === (await target.oid())) {
        if ((await source.mode()) === (await target.mode())) return null;
      }
      const [before, after] = [await leaf(source), await leaf(target)];
      if (before || after) changes.set(path, { from: before, to: after });
      return;
    },
  });
  return changes;
}

export async function switchTree(input: SwitchTreeInput): Promise<void> {
  const { fs, dir, force, cwd } = input;
  const io = fs.promises;
  const abs = (path: string): string => joinPath(dir, path);
  const lstat = (path: string) => io.lstat(abs(path)).catch(absentOnProbe);
  const dotgit = abs('.git');
  // The adapter resolves relative gitdir pointers against the physical worktree.
  const gitdir = (await io.stat(dotgit)).isFile()
    ? String(await io.readFile(dotgit, 'utf8')).slice('gitdir: '.length)
    : dotgit;
  // One parse of the index and of each pack.
  const cache = {};
  const indexed = { fs: new FileSystem(fs), gitdir, cache };

  const staged = new Map<string, Entry>();
  let unmerged: string[] = [];
  await GitIndexManager.acquire(indexed, async (index) => {
    unmerged = index.unmergedPaths;
    for (const { path, oid, mode } of index.entries) staged.set(path, { oid, mode });
  });
  if (unmerged.length > 0 && !force) throw new UnmergedIndexError(unmerged);
  const fileMode = String(await git.getConfig({ fs, dir, path: 'core.filemode' })) !== 'false';

  /** The nearest thing above `path` that is not a real directory. */
  const obstacle = async (path: string): Promise<string | undefined> => {
    for (const parent of parentsOf(path)) {
      const stat = await lstat(parent);
      if (!stat) return undefined;
      if (!stat.isDirectory()) return parent;
    }
    return undefined;
  };
  /** Something is there, links followed. A link to itself counts. */
  const stands = async (path: string): Promise<boolean> => {
    try {
      await io.stat(abs(path));
      return true;
    } catch (error) {
      return (error as { code?: unknown }).code === 'ELOOP' || absentOnProbe(error);
    }
  };
  /** The file on disk is `entry`; `missing` answers for an absent one. */
  const holds = async (path: string, entry: Entry, missing: boolean): Promise<boolean> => {
    // A file or a link now stands where the directory was: not absence, but the user's change.
    // Only a link to nowhere leaves the path absent, as in git.
    const above = await obstacle(path);
    if (above !== undefined) return missing && !(await stands(above));
    const stat = await lstat(path);
    if (!stat) return missing;
    if (entry.mode === GITLINK) return stat.isDirectory();
    if (stat.isDirectory() || stat.isSymbolicLink() !== (entry.mode === 0o120000)) return false;
    if (stat.isSymbolicLink()) {
      const target = new TextEncoder().encode(await io.readlink(abs(path)));
      return (await git.hashBlob({ object: target })).oid === entry.oid;
    }
    if (fileMode && Boolean(stat.mode & 0o100) !== (entry.mode === 0o100755)) return false;
    const object = (await io.readFile(abs(path))) as Uint8Array;
    return (await git.hashBlob({ object })).oid === entry.oid;
  };
  const ignored = (path: string): Promise<boolean> => ignoredCollision({ fs, dir, gitdir }, path);

  const refused = new Map<CheckoutRefusal, string[]>();
  // A path in the way of two new files is listed twice, a changed file once: git's lists.
  const refuse = (why: CheckoutRefusal, path: string): void => {
    const paths = refused.get(why) ?? [];
    if (why !== 'changed' || !paths.includes(path)) refused.set(why, [...paths, path]);
  };
  const write = new Map<string, Entry>();
  const remove = new Set<string>();

  /** The directory at `path` holds nothing but what the index has. */
  const checkDirectory = async (path: string): Promise<void> => {
    for (const [name, entry] of staged) {
      if (!name.startsWith(`${path}/`)) continue;
      if (!(await holds(name, entry, true))) return refuse('changed', name);
    }
    const untracked = async (at: string): Promise<boolean> => {
      for (const name of await io.readdir(abs(at))) {
        const child = `${at}/${name}`;
        if (staged.has(child)) continue;
        const stat = await lstat(child);
        // A repository inside is never ignored, whatever the rules say of its `.git`.
        if (stat !== false && stat.isDirectory() && name !== '.git') {
          if (await untracked(child)) return true;
        } else if (name === '.git' || !(await ignored(child))) return true;
      }
      return false;
    };
    if (await untracked(path)) refuse('directory', path);
    else if (cwd === path || cwd?.startsWith(`${path}/`)) refuse('cwd', cwd);
  };
  /** Nothing the index does not know stands where `path` goes. */
  const absent = async (path: string, why: CheckoutRefusal): Promise<void> => {
    const above = await obstacle(path);
    const standing = above ?? path;
    const stat = await lstat(standing);
    if (!stat || (await ignored(standing))) return;
    if (stat.isDirectory()) await checkDirectory(standing);
    else if (above === undefined || !remove.has(above)) refuse(why, standing);
  };

  if (force) {
    const target = await changedPaths(input, cache, undefined, input.to);
    for (const path of staged.keys()) if (!target.has(path)) remove.add(path);
    for (const path of unmerged) {
      remove.add(path);
      staged.delete(path);
    }
    for (const [path, { to }] of target) {
      if (!to || (same(staged.get(path), to) && (await holds(path, to, false)))) continue;
      write.set(path, to);
      if (path === cwd && (await lstat(path))) {
        throw new Error(`Refusing to remove '${path}' since it is the current working directory.`);
      }
    }
  } else {
    const free: [path: string, why: CheckoutRefusal][] = [];
    const changes = await changedPaths(input, cache, input.from, input.to);
    for (const [path, { from, to }] of changes) {
      const current = staged.get(path);
      if (same(current, to)) continue;
      if (current ? !same(current, from) : from && to) {
        refuse('staged', path);
        continue;
      }
      if (!current) free.push([path, to ? 'untracked-overwritten' : 'untracked-removed']);
      else if (!(await holds(path, current, true))) refuse('changed', path);
      if (to) write.set(path, to);
      else if (current) remove.add(path);
    }
    // New files staged in a directory that becomes a file: git drops them or not, depending on
    // the names beside it. Here they are never dropped.
    for (const name of staged.keys()) {
      if (!changes.has(name) && parentsOf(name).some((above) => changes.get(above)?.to)) {
        refuse('changed', name);
      }
    }
    for (const [path, why] of free) await absent(path, why);
    // git does not look into a directory whose place is already refused to a file.
    const taken = (refused.get('untracked-overwritten') ?? []).filter((at) => changes.get(at)?.to);
    const seen = refused
      .get('changed')
      ?.filter((p) => !parentsOf(p).some((at) => taken.includes(at)));
    if (seen) refused.set('changed', seen);
    if (refused.size > 0) throw new CheckoutConflictError(refused);
  }

  // A missing object stops the switch here, not halfway.
  const blobs = new Map<string, Uint8Array>();
  for (const { oid, mode } of write.values()) {
    if (mode === GITLINK || blobs.has(oid)) continue;
    blobs.set(oid, (await git.readBlob({ fs, dir, cache, oid })).blob);
  }

  const emptied = new Set<string>();
  for (const path of remove) {
    if ((await obstacle(path)) !== undefined) continue;
    const stat = await lstat(path);
    if (stat && !stat.isDirectory()) await io.unlink(abs(path));
    for (const parent of parentsOf(path)) emptied.add(parent);
  }
  for (const path of [...emptied].sort((a, b) => b.length - a.length)) {
    if (path === cwd) continue;
    const stat = await lstat(path);
    if (!stat || !stat.isDirectory()) continue;
    if ((await io.readdir(abs(path))).length === 0) await io.rmdir(abs(path));
  }
  const removeTree = async (path: string): Promise<void> => {
    const stat = await lstat(path);
    if (!stat || !stat.isDirectory()) return stat ? io.unlink(abs(path)) : undefined;
    for (const name of await io.readdir(abs(path))) await removeTree(`${path}/${name}`);
    await io.rmdir(abs(path));
  };
  for (const [path, { oid, mode }] of write) {
    const above = await obstacle(path);
    if (above !== undefined) await io.unlink(abs(above));
    for (const parent of parentsOf(path)) if (!(await lstat(parent))) await io.mkdir(abs(parent));
    const stat = await lstat(path);
    if (mode === GITLINK) {
      if (!stat) await io.mkdir(abs(path));
      continue;
    }
    if (stat !== false && stat.isDirectory()) await removeTree(path);
    await writeWorktreeEntry(io, abs(path), mode, blobs.get(oid) as Uint8Array);
  }
  await GitIndexManager.acquire(indexed, async (index) => {
    for (const path of remove) if (index.has({ filepath: path })) index.delete({ filepath: path });
    for (const [path, { oid, mode }] of write) {
      // A new file staged where a directory comes, and gone from the disk.
      for (const above of parentsOf(path)) {
        if (index.has({ filepath: above })) index.delete({ filepath: above });
      }
      index.insert({ filepath: path, oid, stats: { ...(await io.lstat(abs(path))), mode } });
    }
  });
}
