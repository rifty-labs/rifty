/**
 * Another process puts a link in the place of a directory or a file before each call the command
 * makes of the disk, one run per call. What the link points to stays as it is. The one change let
 * through is of a link put there after the last look at its place: no call looks and writes at once.
 */
import type { FsSync } from '@riftydev/vfs';
import { LinkResolvingFsSync, createMemoryFs } from '@riftydev/vfs/internal';
import isoGit from 'isomorphic-git';
import { expect, it } from 'vitest';
import { type GitFs, vfsToGitFs } from '../src/fs-adapter.ts';
import { type Git, makeGit } from '../src/git.ts';
import { parentsOf } from '../src/worktree-entry.ts';

const AUTHOR = { name: 'T', email: 't@e.com', timestamp: 1_600_000_000, timezoneOffset: 0 };
const COMMITTED = ['p/a', 'p/q/z', 'p/x', 'p/l', 'p/m', 'p/k'];
const encoder = new TextEncoder();

const statOf = (disk: FsSync, path: string) => {
  try {
    return disk.lstatSync(`/repo/${path}`);
  } catch {
    return undefined;
  }
};
const drop = (disk: FsSync, path: string): void => {
  if (statOf(disk, path)) disk.rmSync(`/repo/${path}`, { recursive: true });
};
const write = (disk: FsSync, path: string, content: string): void => {
  disk.mkdirSync(`/repo/${path}`.replace(/\/[^/]*$/, ''), { recursive: true });
  disk.writeFileSync(`/repo/${path}`, encoder.encode(content));
};
const link = (disk: FsSync, path: string, target: string): void => {
  drop(disk, path);
  disk.symlinkSync(target, `/repo/${path}`);
};
const directory = (disk: FsSync, path: string): void => {
  drop(disk, path);
  for (const name of ['one', 's/two']) write(disk, `${path}/${name}`, 'untracked');
};
/** Every file below `path`, with its mode; a link as itself. */
const filesOf = (disk: FsSync, path: string): string[] =>
  disk.readdirSync(`/repo/${path}`).flatMap(({ name }) => {
    const at = `${path}/${name}`;
    const stat = disk.lstatSync(`/repo/${at}`);
    if (stat.isSymbolicLink) return [`${at} -> ${disk.readlinkSync(`/repo/${at}`)}`];
    if (stat.isDirectory) return [`${at}/`, ...filesOf(disk, at)];
    const content = new TextDecoder().decode(disk.readFileBytesSync(`/repo/${at}`));
    return [`${at} ${stat.mode} ${content}`];
  });

/** How the command finds the disk; the files are `p/…` as committed. */
const states: Record<string, [string[], (disk: FsSync, g: Git) => void | Promise<void>]> = {
  'directories in the place of files': [
    ['p/a', 'p/a/s'],
    (disk) => {
      for (const path of ['p/a', 'p/x', 'p/l']) directory(disk, path);
    },
  ],
  'no directory': [['p/q'], (disk) => drop(disk, 'p')],
  'a file in the place of a directory': [
    ['p/q'],
    (disk) => {
      drop(disk, 'p/q');
      write(disk, 'p/q', 'untracked');
    },
  ],
  'links in the place of files': [
    ['p/a', 'p/q'],
    (disk) => {
      for (const path of ['p/a', 'p/x', 'p/q', 'p/m']) link(disk, path, '../other');
      link(disk, 'p/l', 'elsewhere');
    },
  ],
  'files in the place of a link and a submodule, an x bit lost and one got': [
    ['p/a', 'p/l'],
    (disk) => {
      for (const path of ['p/a', 'p/x', 'p/l', 'p/m']) {
        drop(disk, path);
        write(disk, path, 'edited');
      }
      disk.chmodSync('/repo/p/a', 0o755);
    },
  ],
  'files the commit does not have': [
    ['p/e'],
    async (disk, g) => {
      for (const path of ['p/e/f', 'p/e/g', 'p/h']) write(disk, path, 'staged');
      await g.add(['p/e/f', 'p/e/g', 'p/h']);
    },
  ],
};
const commands: Record<string, (g: Git) => Promise<unknown>> = {
  restore: (g) => g.checkout({ op: 'restore', pathspecs: ['.'] }),
  'restore --source': (g) =>
    g.checkout({ op: 'restore', pathspecs: ['.'], source: 'HEAD', removeMissing: true }),
  // `checkout -f` is the same engine.
  'reset --hard': (g) => g.reset({ target: 'HEAD', mode: 'hard' }),
  'stash push': (g) => g.stash('push', 'all'),
  'stash pop': (g) => g.stash('pop'),
};

async function repository(state: string, command: string): Promise<FsSync> {
  const { fsSync } = createMemoryFs();
  // As in the shell: over a view that follows links. The store itself refuses them.
  const disk = new LinkResolvingFsSync(fsSync);
  disk.mkdirSync('/repo', {});
  const fs = vfsToGitFs(disk);
  const g = makeGit({ fs, dir: '/repo' });
  await g.init();
  await g.setConfig('user.name', AUTHOR.name);
  await g.setConfig('user.email', AUTHOR.email);
  for (const path of ['p/a', 'p/q/z', 'p/x', 'p/k']) write(disk, path, 'committed');
  disk.chmodSync('/repo/p/x', 0o755);
  disk.symlinkSync('a', '/repo/p/l');
  await g.add('.');
  const module = { filepath: 'p/m', oid: '1'.repeat(40), mode: 0o160000, add: true };
  if (command !== 'stash push' && command !== 'stash pop') {
    await isoGit.updateIndex({ fs, dir: '/repo', ...module });
    disk.mkdirSync('/repo/p/m', {});
  } else write(disk, 'p/m', 'committed');
  await g.commit({ message: 'all', author: AUTHOR, committer: AUTHOR });
  await states[state]?.[1](disk, g);
  if (command === 'stash pop') {
    await g.stash('push', 'all');
    // An empty directory gives way to a file of the stash.
    if (!statOf(disk, 'p/h')) disk.mkdirSync('/repo/p/h', {});
  }
  // Another's files, by the names the command goes through.
  for (const path of [...COMMITTED, 'p/e/f', 'p/e/g', 'p/h']) {
    const at = path.replace(/^p/, 'notes');
    if (statOf(disk, path)?.isDirectory)
      for (const name of ['one', 's/two']) write(disk, `${at}/${name}`, 'mine');
    else write(disk, at, 'mine');
  }
  write(disk, 'other/one', 'mine');
  return disk;
}

/** A disk of the same files: the repository is built once, each run spoils its own. */
function copyOf(from: FsSync): FsSync {
  const disk = new LinkResolvingFsSync(createMemoryFs().fsSync);
  const walk = (at: string): void => {
    disk.mkdirSync(at, {});
    for (const { name } of from.readdirSync(at)) {
      const path = `${at}/${name}`;
      const stat = from.lstatSync(path);
      if (stat.isSymbolicLink) disk.symlinkSync(from.readlinkSync(path), path);
      else if (stat.isDirectory) walk(path);
      else disk.writeFileSync(path, from.readFileBytesSync(path), stat.mode);
    }
  };
  walk('/repo');
  return disk;
}

/** `before` hears of each call of the worktree: the verb and the path. */
function watched(fs: GitFs, before: (verb: string, path: string) => void): GitFs {
  const calls = Object.entries(fs.promises).map(([verb, call]) => [
    verb,
    async (...args: unknown[]) => {
      const path = String(args[verb === 'symlink' ? 1 : 0]);
      if (/^\/repo\/(?!\.git(\/|$))/.test(path)) before(verb, path.slice('/repo/'.length));
      return (call as (...args: unknown[]) => unknown)(...args);
    },
  ]);
  return { promises: Object.fromEntries(calls) };
}

/** Runs the command; before call `at` of the worktree `place` becomes a link into `notes`. */
async function intrude(from: FsSync, command: string, place: string, at: number) {
  const disk = copyOf(from);
  const fs = vfsToGitFs(disk);
  const before = [...filesOf(disk, 'notes'), ...filesOf(disk, 'other')];
  const target = `${'../'.repeat(place.split('/').length - 1)}${place.replace(/^p/, 'notes')}`;
  let calls = 0;
  let intruded = false;
  /** The paths read since the last change, and those since the link came. */
  let reads: string[] = [];
  let since: string[] = [];
  const through: string[] = [];
  const unseen: string[] = [];
  const intercept = (verb: string, name: string): void => {
    if (calls++ === at && parentsOf(place).every((up) => statOf(disk, up)?.isDirectory)) {
      link(disk, place, target);
      intruded = true;
      since = [];
    }
    if (!['writeFile', 'unlink', 'rmdir', 'mkdir', 'symlink', 'chmod'].includes(verb)) {
      reads.push(name);
      since.push(name);
      return;
    }
    // These two follow a link at the path itself.
    const followed = [...parentsOf(name), ...(/writeFile|chmod/.test(verb) ? [name] : [])];
    // The look at the path ends right before the change: nothing else is read between.
    const other = reads.findLastIndex((read) => read !== name && !parentsOf(name).includes(read));
    for (const up of followed)
      if (!reads.slice(other + 1).includes(up))
        unseen.push(`no look at ${up} before ${verb} ${name}`);
    reads = [];
    if (!intruded || !followed.includes(place) || !statOf(disk, place)?.isSymbolicLink) return;
    if (disk.readlinkSync(`/repo/${place}`) !== target) return;
    through.push(name.replace(/^p/, 'notes'));
    if (since.includes(place)) unseen.push(`${verb} ${name} through the link seen at ${place}`);
  };
  const g = makeGit({ fs: watched(fs, intercept), dir: '/repo' });
  const run = commands[command]?.(g);
  // Left alone, the command does its work.
  if (at < 0) await run;
  else await run?.catch(() => undefined);
  const after = [...filesOf(disk, 'notes'), ...filesOf(disk, 'other')];
  return {
    calls,
    intruded,
    through,
    unseen,
    changed: [
      ...before.filter((line) => !after.includes(line)),
      ...after.filter((line) => !before.includes(line)),
    ],
  };
}

const rows = Object.keys(states)
  .flatMap((state) => Object.keys(commands).map((command) => [command, state]))
  // A stash refuses these (`git.stash.directory-replacement`).
  .filter(
    ([command, state]) =>
      !(command?.startsWith('stash') && /directories|a dir|links/.test(state ?? '')),
  );

it.each(rows)(
  '%s, %s: a link another process puts there',
  { timeout: 30_000 },
  async (command, state) => {
    const wrong = new Set<string>();
    const from = await repository(state as string, command as string);
    const { calls } = await intrude(from, command as string, 'p', -1);
    let runs = 0;
    for (const place of ['p', ...(states[state as string]?.[0] ?? [])]) {
      for (let at = 0; at < calls; at++) {
        const run = await intrude(from, command as string, place, at);
        if (run.intruded) runs += 1;
        for (const line of run.unseen) wrong.add(line);
        if (run.through.length > 1) wrong.add(`${place}: ${run.through.join(', ')}`);
        const lost = run.changed.filter((line) => !run.through.some((to) => line.startsWith(to)));
        if (lost.length > 0) wrong.add(`${place}, call ${at}: ${lost.join(', ')}`);
      }
    }
    expect([...wrong]).toEqual([]);
    expect(runs).toBeGreaterThan(0);
  },
);

it.each<[string, (disk: FsSync) => void, (disk: FsSync) => boolean, string]>([
  [
    'a file in the empty directory',
    (disk) => {
      drop(disk, 'p/a');
      disk.mkdirSync('/repo/p/a/s', { recursive: true });
    },
    (disk) => {
      if (!statOf(disk, 'p/a/s')) return false;
      write(disk, 'p/a/s/mine', 'mine');
      return true;
    },
    'p/a/s/mine',
  ],
  [
    'a link in the place of the missing directory',
    (disk) => drop(disk, 'p'),
    (disk) => {
      if (statOf(disk, 'p')) return false;
      link(disk, 'p', 'notes');
      return true;
    },
    'p',
  ],
])('a restore that keeps untracked files leaves %s', async (_, edit, put, path) => {
  const from = await repository('', 'restore');
  edit(from);
  let puts = 0;
  // The first run is left alone and counts the calls.
  for (let at = -1, all = 0; at < all; at++) {
    const disk = copyOf(from);
    let stood = false;
    let calls = 0;
    const fs = watched(vfsToGitFs(disk), () => {
      if (calls++ === at) stood = put(disk);
    });
    const restore = { op: 'restore' as const, pathspecs: ['p/a'], keepUntracked: true };
    await makeGit({ fs, dir: '/repo' })
      .checkout(restore)
      .catch(() => undefined);
    if (at < 0) all = calls;
    if (stood) puts += 1;
    if (stood) expect(statOf(disk, path), `put before call ${at}`).toBeDefined();
    if (stood && path === 'p') expect(disk.lstatSync('/repo/p').isSymbolicLink).toBe(true);
  }
  expect(puts).toBeGreaterThan(3);
});
