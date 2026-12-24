import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';

afterEach(() => resetSyncMirror());

// Git 2.56's cmd_stash reserves status 1 for merge conflicts. The shell follows Git 2.43.
const version = execFileSync('git', ['--version'], { encoding: 'utf8' });
const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(version) ?? [];
const nativeRefusal = Number(major) > 2 || (major === '2' && Number(minor) >= 56) ? 128 : 1;

async function pair() {
  installMemoryFs();
  const home = mkdtempSync(join(tmpdir(), 'rifty-stash-cli-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const cwd = join(home, 'r');
  mkdirSync(cwd);
  const disk = syncMirror();
  disk.mkdirSync('/r', {});
  const write = (path: string, text: string) => {
    disk.writeFileSync(`/r/${path}`, Buffer.from(text));
    writeFileSync(join(cwd, path), text);
  };
  const oracle = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], {
      cwd,
      encoding: 'utf8',
      env: { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    });
  const compare = async (expected: 0 | 1 | 128, ...args: string[]) => {
    const result = makeCtx({ cwd: '/r' });
    const status = await git(args, result.ctx);
    const native = oracle(...args);
    expect(native.status, args.join(' ')).toBe(expected === 1 ? nativeRefusal : expected);
    expect({ status, stderr: result.err() }, args.join(' ')).toEqual({
      status: expected,
      stderr: native.stderr,
    });
    if (args[0] === 'config') expect(result.out()).toBe(native.stdout);
    if (args[1] === 'pop' && native.stdout.includes('The stash entry is kept')) {
      expect(result.out()).toContain(native.stdout.trimEnd().split('\n').at(-1));
    }
    return result.out();
  };
  const run = (...args: string[]) => compare(0, ...args);
  const refuse = (code: 1 | 128, ...args: string[]) => compare(code, 'stash', ...args);
  await run('init', '-b', 'main');
  const seed = async () => {
    write('first', 'one');
    write('last', 'two');
    await run('add', '.');
    await run('commit', '-m', 'base');
  };
  return { write, run, compare, refuse, seed, disk, cwd, oracle };
}

it('stash refusals match Git for unborn HEAD and empty or out-of-range selectors', async () => {
  const { run, refuse, seed, write } = await pair();
  await refuse(1, 'push');
  await seed();
  expect(await run('stash', 'push')).toBe('No local changes to save\n');
  for (const op of ['pop', 'apply', 'drop']) {
    await refuse(1, op);
    await refuse(1, op, 'stash@{0}');
  }
  write('last', 'change');
  await run('stash', 'push', '-m', 'save');
  for (const op of ['pop', 'apply', 'drop']) await refuse(128, op, 'stash@{1}');
});

it.each(['apply', 'pop'])(
  '%s rejects an overwrite before changing any path or dropping the entry',
  async (op) => {
    const { write, run, refuse, seed, disk } = await pair();
    await seed();
    write('first', 'new');
    write('last', 'also new');
    await run('stash', 'push', '-m', 'save');
    write('last', 'local');
    const before = await run('stash', 'list');
    await refuse(1, op);
    expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('one');
    expect(Buffer.from(disk.readFileBytesSync('/r/last')).toString()).toBe('local');
    expect(await run('stash', 'list')).toBe(before);
  },
);

it('an untracked collision keeps all paths and the selected stash', async () => {
  const { write, run, refuse, seed, disk } = await pair();
  await seed();
  write('first', 'new');
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push', '-m', 'save');
  write('extra', 'local');
  const before = await run('stash', 'list');
  await refuse(1, 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('one');
  expect(Buffer.from(disk.readFileBytesSync('/r/extra')).toString()).toBe('local');
  expect(await run('stash', 'list')).toBe(before);
});

it('conflicting staged changes are refused before restoring even a clean path', async () => {
  const { write, run, seed, disk, cwd, oracle } = await pair();
  await seed();
  write('first', 'new');
  write('last', 'also new');
  await run('stash', 'push', '-m', 'save');
  write('last', 'conflict');
  await run('add', 'last');
  const before = await run('stash', 'list');
  expect(oracle('stash', 'pop').status).toBe(1);
  expect(readFileSync(join(cwd, 'last'), 'utf8')).toContain('<<<<<<< Updated upstream');
  const index = disk.readFileBytesSync('/r/.git/index').slice();
  const result = makeCtx({ cwd: '/r' });
  expect(await git(['stash', 'pop'], result.ctx)).toBe(128);
  expect(result.err()).toContain('git.stash.conflict');
  expect(disk.readFileBytesSync('/r/.git/index')).toEqual(index);
  expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('one');
  expect(Buffer.from(disk.readFileBytesSync('/r/last')).toString()).toBe('conflict');
  expect(await run('stash', 'list')).toBe(before);
});

it('a directory in the way of an added file refuses the entire pop', async () => {
  const { write, run, refuse, seed, disk, cwd } = await pair();
  await seed();
  write('first', 'new');
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push', '-m', 'save');
  mkdirSync(join(cwd, 'extra'));
  disk.mkdirSync('/r/extra', {});
  write('extra/local', 'local');
  const before = await run('stash', 'list');
  await refuse(1, 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('one');
  expect(Buffer.from(disk.readFileBytesSync('/r/extra/local')).toString()).toBe('local');
  expect(await run('stash', 'list')).toBe(before);
});

it('reports tracked and untracked collisions together', async () => {
  const { write, run, refuse, seed } = await pair();
  await seed();
  write('first', 'new');
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push');
  write('extra', 'local');
  write('first', 'local');
  await refuse(1, 'apply');
});

it('pop replaces an empty directory with the saved file', async () => {
  const { write, run, seed, disk, cwd } = await pair();
  await seed();
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push');
  mkdirSync(join(cwd, 'extra'));
  disk.mkdirSync('/r/extra', {});
  await run('stash', 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/extra')).toString()).toBe('staged');
});

it('unsupported options fail before consuming a stash or resetting an edit', async () => {
  const { write, run, seed, disk } = await pair();
  await seed();
  write('first', 'stash');
  await run('stash', 'push');
  write('last', 'local');
  const before = await run('stash', 'list');
  for (const args of [
    ['apply', '--index'],
    ['pop', '--index'],
    ['push', '--include-untracked'],
    ['push', 'last'],
  ]) {
    const result = makeCtx({ cwd: '/r' });
    expect(await git(['stash', ...args], result.ctx)).toBe(128);
    expect(result.err()).toContain('Not implemented: git.stash.');
  }
  expect(await run('stash', 'list')).toBe(before);
  expect(Buffer.from(disk.readFileBytesSync('/r/last')).toString()).toBe('local');
});

it.each([
  ['gone', '[!g]one'],
  ['gone', '[^g]one'],
  ['\u00e9', '?'],
  ['gone', 'GONE', 'core.ignoreCase', 'false'],
  ['gone', '*\n!GONE', 'core.ignoreCase', 'true'],
])('pop and apply keep %j: no rule in %j covers it for git', async (path, rule, ...set) => {
  const { write, refuse, run, seed, disk } = await pair();
  await seed();
  if (set.length) await run('config', ...set);
  write(path, 'stashed');
  await run('add', path);
  await run('stash', 'push');
  write('.gitignore', `${rule}\n`);
  write(path, 'mine');
  await refuse(1, 'apply');
  await refuse(1, 'pop');
  expect(Buffer.from(disk.readFileBytesSync(`/r/${path}`)).toString()).toBe('mine');
});

it.each([
  // Written over `ignorecase = true`: a bare `\\` at its end would join the two lines.
  ['core.hooksPath', '.husky\\', '*\n!GONE', 1],
  ['alias.co', '!f() {\n\tgit checkout "$@" # ; \n}; f', 'gone', 0],
  ['gui.title', ' 5" x', 'gone', 0],
  ['branch.ma"in.description', 'a\\"b ', 'gone', 0],
] as const)('git config %s %j reads back and leaves the rest readable', async (...row) => {
  const [key, value, rule, status] = row;
  const { write, compare, run, seed, disk, cwd } = await pair();
  await seed();
  await run('config', 'core.ignorecase', 'true');
  await run('config', key, value);
  expect(await run('config', '--get', key)).toBe(`${value}\n`);
  const text = Buffer.from(disk.readFileBytesSync('/r/.git/config'));
  writeFileSync(join(cwd, '.git/config'), text);
  expect(await run('config', '--get', key)).toBe(`${value}\n`);
  write('gone', 'stashed');
  await run('add', 'gone');
  await run('stash', 'push');
  write('.gitignore', `${rule}\n`);
  write('gone', 'mine');
  await compare(status, 'stash', 'pop');
  const left = Buffer.from(disk.readFileBytesSync('/r/gone')).toString();
  expect(left).toBe(status === 0 ? 'stashed' : 'mine');
});

it('pop keeps the file and the entry when it cannot read core.ignorecase', async () => {
  const { write, run, seed, disk } = await pair();
  await seed();
  write('gone', 'stashed');
  await run('add', 'gone');
  await run('stash', 'push');
  const before = await run('stash', 'list');
  write('.gitignore', '*\n!GONE\n');
  write('gone', 'mine');
  await run('config', 'core.ignoreCase', '+1');
  const result = makeCtx({ cwd: '/r' });
  expect(await git(['stash', 'pop'], result.ctx)).toBe(128);
  expect(result.err()).toContain('Not implemented: git.config.core.ignorecase');
  expect(await run('stash', 'list')).toBe(before);
  expect(Buffer.from(disk.readFileBytesSync('/r/gone')).toString()).toBe('mine');
});
