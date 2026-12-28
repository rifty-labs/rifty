import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { byBytes } from './branch.ts';
import { configBoolean } from './config-text.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { IgnoreRules } from './ignore-rules.ts';
import { getSwitch, gitdirOf } from './repo-config.ts';
import { GITLINK, entryAt } from './worktree-entry.ts';

export interface ListInput {
  readonly cached: boolean;
  readonly others: boolean;
  readonly modified: boolean;
  readonly deleted: boolean;
  readonly standard: boolean;
  readonly matches: (path: string) => boolean;
}

export interface ListedFile {
  readonly path: string;
  readonly tag: '?' | 'H' | 'M' | 'R' | 'C';
}

interface Entry {
  path: string;
  mode: number;
  oid: string;
  flags: { stage: number; assumeValid: boolean };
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
  const modes =
    ask.modified && configBoolean((await getSwitch(fs, dir, 'core.filemode')) ?? 'true') !== false;
  const autocrlf = ask.modified ? await getSwitch(fs, dir, 'core.autocrlf') : undefined;
  for (const { path, mode, flags, oid } of entries) {
    if (!ask.matches(path)) continue;
    if (ask.cached) rows.push({ tag: flags.stage ? 'M' : 'H', path });
    if (!ask.deleted && !ask.modified) continue;
    const { stat } = await entryAt(io, abs, path);
    if (ask.deleted && !stat) rows.push({ tag: 'R', path });
    if (!ask.modified || flags.assumeValid) continue;
    if (
      stat &&
      (mode === GITLINK
        ? stat.isDirectory()
        : stat.isSymbolicLink() === (mode === 0o120000) && !stat.isDirectory())
    ) {
      if (mode === GITLINK) continue;
      const changedMode =
        modes && !stat.isSymbolicLink() && !!(mode & 0o100) !== !!(stat.mode & 0o100);
      if (!changedMode) {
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
