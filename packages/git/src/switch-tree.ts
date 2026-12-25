/**
 * The files' half of `git checkout` / `git switch`: git's two-tree merge (`unpack-trees.c`,
 * `twoway_merge`) of the commit left and the commit entered over the index and the worktree.
 *
 * The rule: a path is written or removed only where the index has what the commit left has (or
 * nothing, as it does) and the disk has what the index has, or nothing; any other path refuses
 * the whole switch before the first write. `-f` lifts all of this except for the directory of
 * the caller. A file is never deleted because a submodule entry goes away.
 *
 * What stands at a path is asked in one place, `at`. A link is itself, never what it points to: below
 * a link nothing stands, and the link is what is in the way. Only a file the index has is also looked
 * up through the link, as git does, to tell a link that took its place from a file that is gone.
 *
 * isomorphic-git's own checkout compares only the
 * index with the target: a staged edit is overwritten, a file that became a directory fails midway.
 */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import git, { type WalkerEntry } from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { configEntries } from './config-text.ts';
import {
  CallerDirectoryError,
  CheckoutConflictError,
  type CheckoutRefusal,
  UnmergedIndexError,
} from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { type Why, type Worktree, inTheWay } from './in-the-way.ts';
import { writeWorktreeEntry } from './worktree-entry.ts';

export interface Entry {
  readonly oid: string;
  readonly mode: number;
}
export interface Change {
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
  /** git heeds `submodule.recurse`: in a switch, not in a merge. */
  readonly recurses: boolean;
}

export type Stat = Awaited<ReturnType<GitFs['promises']['lstat']>>;
const GITLINK = 0o160000;
export const same = (a: Entry | undefined, b: Entry | undefined): boolean =>
  a !== undefined && b !== undefined && a.oid === b.oid && a.mode === b.mode;
export const parentsOf = (path: string): string[] =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, i, parts) => parts.slice(0, i + 1).join('/'));

/** Paths whose entry differs between the two commits. */
export async function changedPaths(
  { fs, dir }: Pick<SwitchTreeInput, 'fs' | 'dir'>,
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

/** The caller's directory, relative to the repository it is in. */
export function insideOf(dir: string, cwd: string | undefined): string | undefined {
  const root = `${dir}/`.replace(/\/+$/, '/');
  return cwd?.startsWith(root) ? cwd.slice(root.length) : undefined;
}

export async function gitdirOf(fs: GitFs, dir: string): Promise<string> {
  const dotgit = joinPath(dir, '.git');
  // The adapter resolves relative gitdir pointers against the physical worktree.
  return (await fs.promises.stat(dotgit)).isFile()
    ? String(await fs.promises.readFile(dotgit, 'utf8')).slice('gitdir: '.length)
    : dotgit;
}

/** `submodule.recurse`, by git's grammar; a file `[include]` names may set it, and is not read. */
async function recursesInto(io: GitFs['promises'], gitdir: string): Promise<boolean> {
  const texts: string[] = [];
  for (const name of ['config', 'config.worktree']) {
    texts.push(String((await io.readFile(`${gitdir}/${name}`, 'utf8').catch(absentOnProbe)) || ''));
  }
  const last = texts
    .flatMap(configEntries)
    .filter(({ section, subsection, name }) =>
      section === 'submodule'
        ? subsection === undefined && name === 'recurse'
        : /^include(if)?$/.test(section) && name === 'path',
    )
    .at(-1);
  if (last?.section !== 'submodule') return last !== undefined;
  return !/^(|false|no|off|[+-]?(0x)?0+[kmg]?)$/i.test(last.value ?? 'true');
}

export async function switchTree(input: SwitchTreeInput): Promise<void> {
  const { fs, dir, force, cwd } = input;
  const io = fs.promises;
  const abs = (path: string): string => joinPath(dir, path);
  const gitdir = await gitdirOf(fs, dir);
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

  const lstat = (path: string) => io.lstat(abs(path)).catch(absentOnProbe);
  /** What stands at `path`; `above` is the file or link in the place of a directory over it. */
  const at = async (path: string): Promise<{ above?: string; stat: Stat | false }> => {
    for (const parent of parentsOf(path)) {
      const stat = await lstat(parent);
      if (!stat) return { stat };
      if (!stat.isDirectory()) return { above: parent, stat: false };
    }
    return { stat: await lstat(path) };
  };
  /** A file of the index looked up through the link `above` it; `true`: something bars the way. */
  const through = async (above: string, path: string): Promise<Stat | boolean> => {
    if (!((await lstat(above)) as Stat).isSymbolicLink()) return true;
    try {
      return await io.lstat(abs(path));
    } catch (error) {
      const { code } = error as { code?: unknown };
      return code === 'ELOOP' || code === 'ENOTDIR' || absentOnProbe(error);
    }
  };
  /**
   * The disk has `entry`. Unforced, an absent file counts as it, and one behind a link does not: the
   * link is the user's change. With `-f` it is the reverse: a link that gives the file stays (git
   * keeps it if the file is the very one its index remembers, a copy it does not).
   */
  const holds = async (path: string, entry: Entry): Promise<boolean> => {
    const { above, stat: own } = await at(path);
    const stat = above === undefined ? own : await through(above, path);
    if (!stat) return !force;
    if (stat === true || (above !== undefined && !force)) return false;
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

  const refused = new Map<CheckoutRefusal, string[]>();
  // A path in the way of two new files is listed twice, a changed file once: git's lists.
  const refuse = (why: CheckoutRefusal, path: string): void => {
    const paths = refused.get(why) ?? [];
    if (why !== 'changed' || !paths.includes(path)) refused.set(why, [...paths, path]);
  };
  const write = new Map<string, Entry>();
  const remove = new Set<string>();
  /** With `-f`: files of the target that a link in the place of their directory gives. */
  const linked = new Map<string, { to: Entry; link: string }>();

  if (force) {
    const target = await changedPaths(input, cache, undefined, input.to);
    if (cwd !== undefined) {
      const [was, will] = [staged.get(cwd), target.get(cwd)?.to];
      const stays = will?.mode === GITLINK && same(was, will);
      if ((was || will) && !stays && (await at(cwd)).stat) throw new CallerDirectoryError(cwd);
    }
    for (const path of staged.keys()) if (!target.has(path)) remove.add(path);
    for (const path of unmerged) {
      remove.add(path);
      staged.delete(path);
    }
    for (const [path, { to }] of target) {
      if (!to) continue;
      if (same(staged.get(path), to) && (await holds(path, to))) {
        const { above } = await at(path);
        if (above !== undefined) linked.set(path, { to, link: above });
      } else write.set(path, to);
    }
  } else {
    const free: [path: string, why: Why][] = [];
    const changes = await changedPaths(input, cache, input.from, input.to);
    for (const [path, { from, to }] of changes) {
      const current = staged.get(path);
      if (same(current, to)) continue;
      if (current ? !same(current, from) : from && to) {
        refuse('staged', path);
        continue;
      }
      // A submodule is its directory, whatever is in it.
      const checkedOut = (to ?? from)?.mode === GITLINK && (await at(path)).stat;
      const untouched = !current && checkedOut && checkedOut.isDirectory();
      if (!current && !untouched)
        free.push([path, to ? 'untracked-overwritten' : 'untracked-removed']);
      if (current && !(await holds(path, current))) refuse('changed', path);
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
    const worktree: Worktree = {
      indexed: staged,
      cwd,
      at,
      names: (path) => io.readdir(abs(path)),
      unchanged: (path) => holds(path, staged.get(path) as Entry),
      leaves: (path) => remove.has(path) || Boolean(refused.get('staged')?.includes(path)),
    };
    for (const [path, why] of free) {
      const found = await inTheWay(path, why, worktree);
      if (found) refuse(found.why, found.path);
    }
    // git does not look into a directory whose place is already refused to a file.
    const taken = (refused.get('untracked-overwritten') ?? []).filter((at) => changes.get(at)?.to);
    const seen = refused
      .get('changed')
      ?.filter((p) => !parentsOf(p).some((at) => taken.includes(at)));
    if (seen) refused.set('changed', seen);
    if (refused.size > 0) throw new CheckoutConflictError(refused);
    // `submodule.recurse`: git looks for changes in a submodule before a file takes its place, or that
    // of a directory over it. Here it is not looked into.
    for (const [path, { mode }] of input.recurses ? staged : []) {
      if (mode !== GITLINK) continue;
      const taken = [path, ...parentsOf(path)].some((over) => {
        const to = changes.get(over)?.to;
        return to && to.mode !== GITLINK;
      });
      const { stat } = await at(path);
      if (!taken || !stat || !stat.isDirectory()) continue;
      if ((await io.readdir(abs(path))).length === 0) continue;
      if (await recursesInto(io, gitdir))
        throw new NotImplementedError(
          'git.submodule.recurse',
          `a file takes the place of the submodule ${path}`,
        );
    }
  }

  // A missing object stops the switch here, not halfway.
  const blobs = new Map<string, Uint8Array>();
  for (const { oid, mode } of [...write.values(), ...[...linked.values()].map(({ to }) => to)]) {
    if (mode === GITLINK || blobs.has(oid)) continue;
    blobs.set(oid, (await git.readBlob({ fs, dir, cache, oid })).blob);
  }

  const emptied = new Set<string>();
  for (const path of remove) {
    const { above, stat } = await at(path);
    if (above !== undefined) continue;
    if (staged.get(path)?.mode === GITLINK) emptied.add(path);
    else if (stat && !stat.isDirectory()) await io.unlink(abs(path));
    for (const parent of parentsOf(path)) emptied.add(parent);
  }
  for (const path of [...emptied].sort((a, b) => b.length - a.length)) {
    if (path === cwd) continue;
    const { stat } = await at(path);
    if (!stat || !stat.isDirectory()) continue;
    if ((await io.readdir(abs(path))).length === 0) await io.rmdir(abs(path));
  }
  const removeTree = async (path: string): Promise<void> => {
    const { stat } = await at(path);
    if (!stat || !stat.isDirectory()) return stat ? io.unlink(abs(path)) : undefined;
    for (const name of await io.readdir(abs(path))) await removeTree(`${path}/${name}`);
    await io.rmdir(abs(path));
  };
  const place = async (path: string, { oid, mode }: Entry): Promise<void> => {
    const { above } = await at(path);
    if (above !== undefined) await io.unlink(abs(above));
    for (const parent of parentsOf(path)) {
      if (!(await at(parent)).stat) await io.mkdir(abs(parent));
    }
    const { stat } = await at(path);
    if (mode === GITLINK) {
      if (stat && !stat.isDirectory()) await io.unlink(abs(path));
      if (!stat || !stat.isDirectory()) await io.mkdir(abs(path));
      return;
    }
    if (stat !== false && stat.isDirectory()) await removeTree(path);
    await writeWorktreeEntry(io, abs(path), mode, blobs.get(oid) as Uint8Array);
  };
  for (const [path, entry] of write) await place(path, entry);
  // The switch may have replaced a link, or changed what it points to: a link that no longer gives
  // every file goes, and all of them are written. That can change what another link gives.
  for (let settled = false; !settled; ) {
    settled = true;
    for (const [path, { to, link }] of linked) {
      if (write.has(path) || (await holds(path, to))) continue;
      settled = false;
      for (const [name, other] of linked) {
        if (other.link !== link) continue;
        await place(name, other.to);
        write.set(name, other.to);
      }
    }
  }
  await GitIndexManager.acquire(indexed, async (index) => {
    for (const path of remove) if (index.has({ filepath: path })) index.delete({ filepath: path });
    for (const [path, { oid, mode }] of write) {
      // A new file staged where a directory comes, and gone from the disk.
      for (const above of parentsOf(path)) {
        if (index.has({ filepath: above })) index.delete({ filepath: above });
      }
      index.insert({ filepath: path, oid, stats: { ...((await at(path)).stat as Stat), mode } });
    }
  });
}
