import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { byBytes } from './branch.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs, GitStat } from './fs-adapter.ts';
import { IgnoreRules } from './ignore-rules.ts';
import { getSwitch, gitdirOf, tracksFileMode, tracksLinks } from './repo-config.ts';
import { GITLINK, diskMode, entryAt, executableChanged } from './worktree-entry.ts';

export interface ListInput {
  /** Select all index entries or filter them in the same pass, e.g. regular files for git grep. */
  readonly cached: boolean | ((mode: number, assumeValid: boolean) => boolean);
  readonly others: boolean;
  readonly modified: boolean;
  readonly deleted: boolean;
  readonly standard: boolean;
  readonly matches: (path: string, submodule?: boolean) => boolean;
  /** Whether an exclusion takes `dir/`. Nothing untracked is shown of it, unless it has tracked files. */
  readonly excludes: (dir: string) => boolean;
}

export interface ListedFile {
  readonly path: string;
  readonly tag: '?' | 'H' | 'M' | 'R' | 'C';
}

/** Every directory above these files. */
export function directoriesOf(files: Iterable<string>): Set<string> {
  const found = new Set<string>();
  for (const file of files)
    for (let at = file.lastIndexOf('/'); at > 0; at = file.lastIndexOf('/', at - 1))
      found.add(file.slice(0, at));
  return found;
}

interface Entry {
  path: string;
  mode: number;
  oid: string;
  flags: { stage: number; assumeValid: boolean };
  ctimeSeconds: number;
  ctimeNanoseconds: number;
  mtimeSeconds: number;
  mtimeNanoseconds: number;
  ino: number;
  size: number;
}

/**
 * The file is as the index last saw it, `ino` has the exact mtime (fs-adapter). One of the time the
 * index was `written` or later may have changed since in the same millisecond.
 */
function unchanged(entry: Entry, stat: GitStat, written: number): boolean {
  const at = (ms: number, seconds: number, nanoseconds: number): boolean => {
    const whole = Math.floor(ms / 1000);
    return whole === seconds && Math.floor((ms - whole * 1000) * 1e6) === nanoseconds;
  };
  return (
    stat.mtimeMs < written &&
    at(stat.mtimeMs, entry.mtimeSeconds, entry.mtimeNanoseconds) &&
    at(stat.ctimeMs, entry.ctimeSeconds, entry.ctimeNanoseconds) &&
    stat.ino % 2 ** 32 === entry.ino &&
    stat.size % 2 ** 32 === entry.size
  );
}

/** No HEAD. Others first, then the requested rows per index entry, including repeated names. */
export async function lsFiles(fs: GitFs, dir: string, ask: ListInput): Promise<ListedFile[]> {
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  const reader = new FileSystem(fs);
  const abs = (path: string) => joinPath(dir, path);
  let entries: Entry[] = [];
  await GitIndexManager.acquire(
    { fs: reader, gitdir, cache: {}, allowUnmerged: true },
    async (index) => {
      entries = index.entriesFlat;
    },
  );
  const rows: ListedFile[] = [];
  if (ask.others) {
    const tracked = new Map(entries.map((e) => [e.path, e.mode]));
    const inIndex = directoriesOf(tracked.keys());
    const rules = ask.standard ? new IgnoreRules({ fs, dir, gitdir }) : undefined;
    const walk = async (parent: string) => {
      for (const name of await io.readdir(abs(parent))) {
        if (name === '.git') continue;
        const path = parent ? `${parent}/${name}` : name;
        if (tracked.get(path) === GITLINK) continue;
        const stat = await io.lstat(abs(path)).catch(absentOnProbe);
        if (!stat) continue;
        const directory = stat.isDirectory();
        if (!directory && tracked.has(path)) continue;
        if (await rules?.cover(path, directory)) continue;
        if (directory) {
          if (inIndex.has(path)) {
            await walk(path);
            continue;
          }
          if (ask.excludes(`${path}/`)) continue;
          // A nested repository is one untracked entry, never its contents.
          const metadata = abs(`${path}/.git`);
          const at = await io.lstat(metadata).catch(absentOnProbe);
          const nested =
            at &&
            (at.isDirectory()
              ? await io.lstat(`${metadata}/HEAD`).catch(absentOnProbe)
              : at.isFile() && String(await io.readFile(metadata, 'utf8')).startsWith('gitdir: '));
          if (!nested) await walk(path);
          else if (ask.matches(`${path}/`)) rows.push({ tag: '?', path: `${path}/` });
        } else if ((stat.isFile() || stat.isSymbolicLink()) && ask.matches(path))
          rows.push({ tag: '?', path });
      }
    };
    await walk('');
    rows.sort((a, b) => byBytes(a.path, b.path));
  }
  const track = ask.modified && (await tracksFileMode(fs, dir));
  const links = !ask.modified || (await tracksLinks(fs, dir));
  const index = ask.modified && (await io.lstat(joinPath(gitdir, 'index')).catch(absentOnProbe));
  const written = index ? index.mtimeMs : 0;
  const autocrlf = ask.modified ? await getSwitch(fs, dir, 'core.autocrlf') : undefined;
  for (const entry of entries) {
    const { path, mode, flags, oid } = entry;
    if (!ask.matches(path, mode === GITLINK)) continue;
    if (typeof ask.cached === 'function' ? ask.cached(mode, flags.assumeValid) : ask.cached)
      rows.push({ tag: flags.stage ? 'M' : 'H', path });
    if (!ask.deleted && !ask.modified) continue;
    const { stat } = await entryAt(io, abs, path);
    if (ask.deleted && !stat) rows.push({ tag: 'R', path });
    if (!ask.modified || (stat && flags.assumeValid)) continue;
    const now =
      stat && !stat.isDirectory()
        ? diskMode(stat.isSymbolicLink() ? 0o120000 : 0o100000 | stat.mode, mode, track, links)
        : 0;
    if (mode === GITLINK && stat && stat.isDirectory()) continue;
    if (stat && now >> 12 === mode >> 12) {
      if (!executableChanged(mode, now)) {
        if (unchanged(entry, stat, written)) continue;
        const object = stat.isSymbolicLink()
          ? new TextEncoder().encode(await io.readlink(abs(path)))
          : ((await reader.read(abs(path), { autocrlf })) as Uint8Array | null);
        if (object && (await git.hashBlob({ object })).oid === oid) continue;
      }
    }
    rows.push({ tag: 'C', path });
  }
  return rows;
}
