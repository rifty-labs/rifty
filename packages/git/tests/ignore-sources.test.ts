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
