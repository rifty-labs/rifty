import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it, onTestFinished } from 'vitest';
import {
  makeGit,
  porcelainStatusLines,
  requireSupportedStatusEntries,
  vfsToGitFs,
} from '../src/index.ts';

async function pair() {
  const disk = linkView(new MemoryFsSync());
  disk.mkdirSync('/r', {});
  const g = makeGit({ dir: '/r', fs: vfsToGitFs(disk) });
  await g.init();
  const home = mkdtempSync(join(tmpdir(), 'rifty-ignore-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const cwd = join(home, 'r');
  mkdirSync(cwd);
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
      stdio: 'pipe',
    });
  git('init', '-q');
  const write = (path: string, text: string) => {
    writeFileSync(join(cwd, path), text);
    disk.writeFileSync(join('/r', path), new TextEncoder().encode(text));
  };
  const compare = async () => {
    const rows = requireSupportedStatusEntries(await g.status()).flatMap(({ filepath, status }) =>
      porcelainStatusLines(status).map((xy) => `${xy} ${filepath}\n`),
    );
    expect(rows.join('')).toBe(git('status', '--porcelain=v1', '-uall'));
  };
  return { disk, g, cwd, git, write, compare };
}

it('a symlinked .gitignore is a link to stage, never a source of rules', async () => {
  const { disk, g, cwd, git, write, compare } = await pair();
  write('../rules', 'visible\n');
  disk.symlinkSync('../rules', '/r/.gitignore');
  symlinkSync('../rules', join(cwd, '.gitignore'));
  write('visible', 'x');
  await compare();
  expect(await g.statusSkips('visible')).toBe(false);
  git('add', '.');
  await g.add('.');
  await compare();
});

it.each(['relative', 'absolute'])(
  'status reads info/exclude through the %s gitdir: file',
  async (kind) => {
    const { disk, cwd, g, write, compare } = await pair();
    disk.mkdirSync('/r/.git/info', { recursive: true });
    write('.git/info/exclude', 'hidden\n');
    const target = join(cwd, '../metadata');
    renameSync(join(cwd, '.git'), target);
    disk.renameSync('/r/.git', '/metadata');
    writeFileSync(join(cwd, '.git'), `gitdir: ${kind === 'relative' ? '../metadata' : target}\n`);
    disk.writeFileSync(
      '/r/.git',
      new TextEncoder().encode(`gitdir: ${kind === 'relative' ? '../metadata' : '/metadata'}\n`),
    );
    write('hidden', 'x');
    write('visible', 'y');
    await compare();
    expect(await g.statusSkips('hidden')).toBe(false);
    write('../metadata/info/exclude', 'visible\n');
    await compare();
  },
);

it.each(['file', 'link', 'absent'])(
  'external excludes stay at root scope with root .gitignore %s',
  async (kind) => {
    const { disk, cwd, git, g, write, compare } = await pair();
    disk.mkdirSync('/r/.git/info', { recursive: true });
    write('.git/info/exclude', '/hidden\n*.txt');
    renameSync(join(cwd, '.git'), join(cwd, '../meta'));
    disk.renameSync('/r/.git', '/meta');
    write('.git', 'gitdir: ../meta\n');
    mkdirSync(join(cwd, 'src'));
    disk.mkdirSync('/r/src', {});
    if (kind === 'file') write('.gitignore', '!src/a.txt\n');
    if (kind === 'link') {
      write('../rules', '!src/a.txt\n');
      symlinkSync('../rules', join(cwd, '.gitignore'));
      disk.symlinkSync('../rules', '/r/.gitignore');
    }
    write('src/.gitignore', '!b.txt\n');
    for (const path of ['hidden', 'src/hidden', 'src/a.txt', 'src/b.txt', 'src/c.txt'])
      write(path, 'x');
    await compare();
    git('add', '.');
    await g.add('.');
    await compare();
  },
);

it.each(['relative', 'absolute', 'trailing space'])(
  'the %s gitdir pointer selects one physical directory for index and rules',
  async (kind) => {
    const { disk, cwd, git, g, write, compare } = await pair();
    write('base', 'x');
    git('add', 'base');
    await g.add('base');
    disk.mkdirSync('/r/.git/info', { recursive: true });
    write('.git/info/exclude', 'hidden\n');
    const home = join(cwd, '..');
    const space = kind === 'trailing space';
    const actual = space ? '/meta ' : '/real/meta';
    for (const path of ['/real/d', '/meta/info']) {
      mkdirSync(home + path, { recursive: true });
      disk.mkdirSync(path, { recursive: true });
    }
    write('../meta/info/exclude', 'visible\n');
    symlinkSync('real/d', join(home, 'hop'));
    disk.symlinkSync('real/d', '/hop');
    renameSync(join(cwd, '.git'), home + actual);
    disk.renameSync('/r/.git', actual);
    const pointer = (root: string) =>
      `gitdir: ${kind === 'absolute' ? root : '..'}${space ? actual : '/hop/../meta'}\r\n`;
    writeFileSync(join(cwd, '.git'), pointer(home));
    disk.writeFileSync('/r/.git', new TextEncoder().encode(pointer('')));
    write('hidden', 'x');
    write('visible', 'y');
    await compare();
    git('add', '.');
    await g.add('.');
    await compare();
  },
);

it('an empty gitdir pointer cannot import worktree info/exclude', async () => {
  const { disk, cwd, git, g, write } = await pair();
  renameSync(join(cwd, '.git'), join(cwd, '../meta'));
  disk.renameSync('/r/.git', '/meta');
  write('.git', 'gitdir: \n');
  mkdirSync(join(cwd, 'info'));
  disk.mkdirSync('/r/info', {});
  write('info/exclude', 'visible\n');
  write('visible', 'x');
  expect(() => git('status', '--porcelain=v1')).toThrow();
  await expect(g.status()).rejects.toMatchObject({ code: 'EINVAL' });
});

it('stages CRLF text and a symlink in the same tree as Git through a gitdir pointer', async () => {
  const { disk, cwd, git, g, write } = await pair();
  renameSync(join(cwd, '.git'), join(cwd, '../meta'));
  disk.renameSync('/r/.git', '/meta');
  write('.git', 'gitdir: ../meta\n');
  git('config', 'core.autocrlf', 'true');
  await g.setConfig('core.autocrlf', 'true');
  write('text', 'first\r\nsecond\r\n');
  symlinkSync('text', join(cwd, 'link'));
  disk.symlinkSync('text', '/r/link');
  git('add', '.');
  await g.add('.');
  await g.commit({
    message: 'stage',
    author: { name: 'T', email: 't@example.com', timestamp: 1600000000, timezoneOffset: 0 },
  });
  expect((await g.log({ depth: 1 }))[0]?.tree).toBe(git('write-tree').trim());
});
