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

// git's files here have the modes rifty gives: the adapter's umask, whatever the caller's.
process.umask(0o022);

const author = { name: 'T', email: 't@example.com', timestamp: 1600000000, timezoneOffset: 0 };

async function pair(ignored: boolean, emptyGitDir = false) {
  const home = mkdtempSync(join(tmpdir(), 'rifty-stash-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  // Else git goes on in the background after a commit, while the files are read or removed.
  writeFileSync(join(home, '.gitconfig'), '[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n');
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
  if (emptyGitDir) {
    mkdirSync(join(cwd, '.git'));
    disk.mkdirSync('/r/.git', {});
  }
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

it.each([
  ['NEW', 'false', false],
  ['NEW', 'true', true],
  ['new', 'false', true],
  ['src/', 'false', true],
  // Rules git reads as "not this file".
  ['[!n]ew', 'false', false],
  ['[^n]ew', 'false', false],
  ['src\n!src/', 'false', false],
] as const)(
  'pop checks %s with core.ignorecase=%s before replacing a local file',
  async (rule, value, ignored) => {
    const { native, g, write, stage, compare, link } = await pair(false);
    native('config', 'core.ignorecase', value);
    await g.setConfig('core.ignorecase', value);
    write('.gitignore', `${rule}\n`);
    await stage('.gitignore');
    native('commit', '-qm', 'rules');
    await g.commit({ author, message: 'rules' });
    write('src/plain', 'also saved');
    link('src/new', 'tool');
    await stage('src/new');
    native('stash', 'push');
    await g.stash('push');
    write('src/new', 'valuable');
    for (const op of ['apply', 'pop'] as const) {
      if (ignored) {
        if (op === 'apply') continue;
        native('stash', op);
        await g.stash(op);
      } else {
        expect(() => native('stash', op)).toThrow('untracked working tree files');
        await expect(g.stash(op)).rejects.toThrow('untracked working tree files');
      }
      await compare();
    }
  },
);

it.each(['missing', 'dirty'])(
  'pop leaves a %s file alone when the index already includes the mode change',
  async (state) => {
    const { native, g, write, stage, compare, remove } = await pair(true);
    write('src/plain', 'base\n', 0o755);
    native('stash', 'push');
    await g.stash('push');
    write('src/plain', 'staged', 0o755);
    await stage('src/plain');
    if (state === 'missing') remove('src/plain');
    else write('src/plain', 'dirty', 0o755);
    native('stash', 'pop');
    await g.stash('pop');
    await compare();
  },
);

it.each(['stash', 'index'])(
  'pop refuses a link renamed in the %s and deleted on the other side',
  async (side) => {
    const { native, g, write, remove, link, stage, disk } = await pair(false);
    write('src/plain', 'saved');
    remove('src/link');
    if (side === 'stash') {
      link('src/new', 'tool');
      await stage('src/new');
    }
    native('stash', 'push');
    await g.stash('push');
    remove('src/link');
    await stage('src/link');
    if (side === 'index') {
      link('src/new', 'tool');
      await stage('src/new');
    }
    const index = disk.readFileBytesSync('/r/.git/index').slice();
    const stash = await g.resolveRef('refs/stash');
    expect(() => native('stash', 'pop')).toThrow();
    expect(native('ls-files', '-u')).toContain('src/new');
    await expect(g.stash('pop')).rejects.toThrow('git.stash.conflict');
    expect(await g.resolveRef('refs/stash')).toBe(stash);
    expect(disk.readFileBytesSync('/r/.git/index')).toEqual(index);
    expect(Buffer.from(disk.readFileBytesSync('/r/src/plain')).toString()).toBe('base\n');
  },
);

it('pop protects a file inside a directory re-included by nested ignore rules', async () => {
  const { native, g, cwd, disk, link, write, stage } = await pair(false);
  write('.gitignore', '*.log/\n');
  write('src/.gitignore', '!keep.log/\n');
  await stage('.gitignore', 'src/.gitignore');
  native('commit', '-qm', 'rules');
  await g.commit({ author, message: 'rules' });
  mkdirSync(join(cwd, 'src/keep.log'));
  disk.mkdirSync('/r/src/keep.log', {});
  link('src/keep.log/new', '../tool');
  await stage('src/keep.log/new');
  native('stash', 'push');
  await g.stash('push');
  mkdirSync(join(cwd, 'src/keep.log'), { recursive: true });
  disk.mkdirSync('/r/src/keep.log', { recursive: true });
  write('src/keep.log/new', 'valuable');
  expect(() => native('stash', 'pop')).toThrow('untracked working tree files');
  await expect(g.stash('pop')).rejects.toThrow('untracked working tree files');
  expect(Buffer.from(disk.readFileBytesSync('/r/src/keep.log/new')).toString()).toBe('valuable');
  expect(await g.stash('list')).toHaveLength(1);
});

it('pop refuses a saved mode change over a staged directory before writing', async () => {
  const { native, g, write, stage, remove, cwd, disk } = await pair(false);
  write('src/link-before', 'saved');
  await stage('src/link-before');
  write('src/plain', 'base\n', 0o755);
  native('stash', 'push');
  await g.stash('push');
  remove('src/plain');
  await stage('src/plain');
  mkdirSync(join(cwd, 'src/plain'));
  disk.mkdirSync('/r/src/plain', {});
  write('src/plain/child', 'local');
  await stage('src/plain/child');
  const index = disk.readFileBytesSync('/r/.git/index').slice();
  const stash = await g.resolveRef('refs/stash');
  expect(() => native('stash', 'pop')).toThrow();
  expect(native('ls-files', '-u')).toContain('src/plain');
  await expect(g.stash('pop')).rejects.toThrow('git.stash.conflict');
  expect(await g.resolveRef('refs/stash')).toBe(stash);
  expect(disk.readFileBytesSync('/r/.git/index')).toEqual(index);
  expect(disk.readdirSync('/r/src').map((e) => e.name)).not.toContain('link-before');
  expect(Buffer.from(disk.readFileBytesSync('/r/src/plain/child')).toString()).toBe('local');
});

it('pop protects an untracked case mismatch in a freshly initialized repository', async () => {
  const { native, g, write, stage, compare, link } = await pair(false);
  write('.gitignore', 'NEW\n');
  await stage('.gitignore');
  native('commit', '-qm', 'rules');
  await g.commit({ author, message: 'rules' });
  link('src/new', 'tool');
  await stage('src/new');
  native('stash', 'push');
  await g.stash('push');
  write('src/new', 'valuable');
  expect(() => native('stash', 'pop')).toThrow('untracked working tree files');
  await expect(g.stash('pop')).rejects.toThrow('untracked working tree files');
  await compare();
});

it('pop of a stash from the previous writer preserves unrelated links, executables and ignored paths', async () => {
  const { native, g, repo, write, stage, compare } = await pair(false);
  write('.gitignore', 'src/other\n');
  write('src/other', 'ignored tracked');
  await stage('.gitignore', 'src/other');
  native('commit', '-qm', 'ignored');
  await g.commit({ author, message: 'ignored' });
  write('src/plain', 'saved');
  native('stash', 'push');
  await git.stash({ ...repo, op: 'push' });
  await compare();
  native('stash', 'pop');
  await g.stash('pop');
  await compare();
});

it.each([false, true])(
  'init is case-sensitive and re-init keeps explicit core.ignorecase (pre-made .git=%s)',
  async (emptyGitDir) => {
    const { g, disk, native } = await pair(false, emptyGitDir);
    expect(String(await g.getConfig('core.ignorecase'))).toBe(
      native('config', '--get', '--type=bool', '--default=false', 'core.ignorecase'),
    );
    native('config', 'core.ignorecase', 'true');
    native('init', '-q');
    expect(native('config', '--get', 'core.ignorecase')).toBe('true');
    await g.setConfig('core.ignorecase', 'true');
    const config = disk.readFileBytesSync('/r/.git/config').slice();
    await g.init();
    expect(disk.readFileBytesSync('/r/.git/config')).toEqual(config);
  },
);

it('pop refuses a native stash with untracked files without losing its third parent', async () => {
  const { native, g, disk, cwd } = await pair(false);
  writeFileSync(join(cwd, 'src/plain'), 'saved');
  writeFileSync(join(cwd, 'src/other'), 'only copy');
  native('stash', 'push', '-u');
  const stash = native('rev-parse', 'refs/stash');
  expect(native('show', 'refs/stash^3:src/other')).toBe('only copy');
  // Transfer the native stash and its reachable loose objects into the matching VFS checkout.
  const transfer = (path: string) => {
    disk.mkdirSync(`/r/.git/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true });
    disk.writeFileSync(`/r/.git/${path}`, readFileSync(join(cwd, '.git', path)));
  };
  for (const row of native('rev-list', '--objects', 'refs/stash').split('\n'))
    transfer(`objects/${row.slice(0, 2)}/${row.slice(2, 40)}`);
  transfer('refs/stash');
  transfer('logs/refs/stash');
  const log = disk.readFileBytesSync('/r/.git/logs/refs/stash').slice();
  const index = disk.readFileBytesSync('/r/.git/index').slice();
  native('stash', 'pop');
  expect(readFileSync(join(cwd, 'src/other'), 'utf8')).toBe('only copy');
  await expect(g.stash('pop')).rejects.toThrow('Cannot safely apply');
  expect(disk.readFileBytesSync('/r/.git/logs/refs/stash')).toEqual(log);
  expect(disk.readdirSync('/r/src').map((e) => e.name)).not.toContain('other');
  expect(await g.resolveRef('refs/stash')).toBe(stash);
  expect(disk.readFileBytesSync('/r/.git/index')).toEqual(index);
  expect(Buffer.from(disk.readFileBytesSync('/r/src/plain')).toString()).toBe('base\n');
});

it('core.fileMode=false keeps an ignored chmod on disk and out of the stash tree', async () => {
  const { native, g, repo, write, compare } = await pair(false);
  native('config', 'core.fileMode', 'false');
  await g.setConfig('core.filemode', 'false');
  write('src/plain', 'base\n', 0o755);
  write('src/tool', 'edited\n', 0o644);
  native('stash', 'push', '-m', 'mode');
  await g.stash('push', 'mode');
  await compare();
  const saved = await git.readCommit({ ...repo, oid: await g.resolveRef('refs/stash') });
  expect(saved.commit.tree).toBe(native('rev-parse', 'refs/stash^{tree}'));
  const staged = await git.readCommit({ ...repo, oid: saved.commit.parent[1]! });
  expect(staged.commit.tree).toBe(native('rev-parse', 'refs/stash^2^{tree}'));
  native('stash', 'pop');
  await g.stash('pop');
  await compare();
});
