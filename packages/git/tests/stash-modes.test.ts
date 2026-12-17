import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { expect, it, onTestFinished } from 'vitest';
import { makeGit, vfsToGitFs } from '../src/index.ts';

const author = { name: 'T', email: 't@example.com', timestamp: 1600000000, timezoneOffset: 0 };

async function pair(ignored: boolean) {
  const home = mkdtempSync(join(tmpdir(), 'rifty-stash-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const cwd = join(home, 'r');
  mkdirSync(join(cwd, 'src'), { recursive: true });
  const native = (...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      stdio: 'pipe',
      encoding: 'utf8',
      env: { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    }).trimEnd();
  const disk = linkView(new MemoryFsSync());
  disk.mkdirSync('/r/src', { recursive: true });
  const repo = { fs: vfsToGitFs(disk), dir: '/r' };
  const g = makeGit(repo);
  const write = (name: string, content: string, mode = 0o644) => {
    writeFileSync(join(cwd, name), content);
    chmodSync(join(cwd, name), mode);
    disk.writeFileSync(`/r/${name}`, Buffer.from(content));
    disk.chmodSync(`/r/${name}`, mode);
  };
  const remove = (name: string) => {
    unlinkSync(join(cwd, name));
    disk.rmSync(`/r/${name}`, {});
  };
  const link = (name: string, target: string) => {
    symlinkSync(target, join(cwd, name));
    disk.symlinkSync(target, `/r/${name}`);
  };
  const stage = async (...names: string[]) => {
    native('add', '-f', ...names);
    for (const name of names) await g.add(name, { force: true });
  };
  native('init', '-q', '-b', 'main');
  await g.init();
  for (const [key, value] of [
    ['user.name', author.name],
    ['user.email', author.email],
  ] as const) {
    native('config', key, value);
    await g.setConfig(key, value);
  }
  write('.gitignore', ignored ? 'src\n' : '');
  write('src/tool', 'old\n', 0o755);
  write('src/plain', 'base\n');
  link('src/link', 'tool');
  await stage('.gitignore', 'src/tool', 'src/plain', 'src/link');
  native('commit', '-qm', 'base');
  await g.commit({ author, message: 'base' });
  const compare = async () => {
    const rows: string[] = [];
    await git.walk({
      ...repo,
      trees: [git.STAGE()],
      map: async (path, [entry]) => {
        if (entry && (await entry.type()) === 'blob')
          rows.push(`${(await entry.mode()).toString(8)} ${await entry.oid()} 0\t${path}`);
      },
    });
    expect(rows.sort()).toEqual(native('ls-files', '--stage').split('\n').sort());
    for (const name of ['tool', 'plain', 'link', 'new', 'other']) {
      const path = join(cwd, 'src', name);
      const at = `/r/src/${name}`;
      const stat = lstatSync(path, { throwIfNoEntry: false });
      expect(
        disk.readdirSync('/r/src').some((e) => e.name === name),
        name,
      ).toBe(!!stat);
      if (!stat) continue;
      const actual = disk.lstatSync(at);
      expect(!!actual.isSymbolicLink, name).toBe(stat.isSymbolicLink());
      if (stat.isSymbolicLink()) expect(disk.readlinkSync(at)).toBe(readlinkSync(path));
      else {
        expect(actual.mode).toBe(stat.mode & 0o777);
        expect(Buffer.from(disk.readFileBytesSync(at))).toEqual(readFileSync(path));
      }
    }
    expect(await g.stash('list')).toHaveLength(
      native('stash', 'list').split('\n').filter(Boolean).length,
    );
  };
  return { native, g, repo, write, link, remove, stage, compare, cwd, disk };
}

it.each([true, false])(
  'push saves separate index and worktree trees and pop restores them (ignored=%s)',
  async (ignored) => {
    const { native, g, repo, write, remove, link, stage, compare } = await pair(ignored);
    write('src/tool', 'edited\n', 0o755);
    remove('src/link');
    link('src/link', 'staged');
    link('src/new', 'missing');
    await stage('src/link', 'src/new');
    remove('src/link');
    link('src/link', 'working');
    write('src/plain', 'base\n', 0o755);
    write('src/other', 'untracked\n');
    native('stash', 'push', '-m', 'modes');
    await g.stash('push', 'modes');
    await compare();
    const saved = await git.readCommit({ ...repo, oid: await g.resolveRef('refs/stash') });
    expect(saved.commit.tree).toBe(native('rev-parse', 'refs/stash^{tree}'));
    expect(saved.commit.parent).toHaveLength(2);
    const index = await git.readCommit({ ...repo, oid: saved.commit.parent[1] as string });
    expect(index.commit.tree).toBe(native('rev-parse', 'refs/stash^2^{tree}'));
    native('stash', 'pop');
    await g.stash('pop');
    await compare();
  },
);

it.each([true, false])(
  'apply restores a file replaced by a link and keeps the stash (ignored=%s)',
  async (ignored) => {
    const { native, g, remove, link, compare } = await pair(ignored);
    remove('src/plain');
    link('src/plain', 'tool');
    native('stash', 'push', '-m', 'replacement');
    await g.stash('push', 'replacement');
    await compare();
    native('stash', 'apply');
    await g.stash('apply');
    await compare();
  },
);

it('create leaves refs, index, and worktree alone and records an executable-bit-only edit', async () => {
  const { native, g, repo, write, compare } = await pair(true);
  write('src/tool', 'old\n', 0o644);
  const commit = native('stash', 'create');
  const saved = await g.stash('create');
  if (typeof saved !== 'string') throw new Error('no stash commit');
  expect((await git.readCommit({ ...repo, oid: saved })).commit.tree).toBe(
    native('rev-parse', `${commit}^{tree}`),
  );
  await compare();
});

it('pop restores deleted links and turns a link into an executable without changing its target', async () => {
  const { native, g, write, remove, link, stage, compare } = await pair(true);
  link('src/new', 'plain');
  await stage('src/new');
  native('commit', '-qm', 'link');
  await g.commit({ author, message: 'link' });
  remove('src/link');
  remove('src/new');
  write('src/new', 'replace\n', 0o755);
  native('stash', 'push', '-m', 'kinds');
  await g.stash('push', 'kinds');
  await compare();
  native('stash', 'pop');
  await g.stash('pop');
  await compare();
});

it('pop recovers a staged link that was missing on disk at push', async () => {
  const { native, g, stage, compare, link, remove } = await pair(true);
  link('src/new', 'missing');
  await stage('src/new');
  remove('src/new');
  native('stash', 'push');
  await g.stash('push');
  await compare();
  native('stash', 'pop');
  await g.stash('pop');
  await compare();
});

it.each([true, false])(
  'apply combines independent mode and content changes (stashed content=%s)',
  async (content) => {
    const { native, g, write, stage, compare } = await pair(true);
    write('src/plain', content ? 'stash\n' : 'base\n', content ? 0o644 : 0o755);
    native('stash', 'push');
    await g.stash('push');
    write('src/plain', content ? 'base\n' : 'index\n', content ? 0o755 : 0o644);
    await stage('src/plain');
    native('stash', 'apply');
    await g.stash('apply');
    await compare();
  },
);

it('add, stash and pop share a separate Git directory through a relative pointer', async () => {
  const { native, g, write, link, stage, compare, cwd, disk } = await pair(true);
  renameSync(join(cwd, '.git'), join(cwd, '../metadata'));
  disk.renameSync('/r/.git', '/metadata');
  write('.git', 'gitdir: ../metadata\n');
  link('src/new', 'tool');
  await stage('src/new');
  write('src/tool', 'changed\n', 0o755);
  native('stash', 'push', '-m', 'separate');
  await g.stash('push', 'separate');
  await compare();
  native('stash', 'pop');
  await g.stash('pop');
  await compare();
});
