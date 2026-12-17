import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';

afterEach(() => resetSyncMirror());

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
  const run = async (...args: string[]) => {
    const result = makeCtx({ cwd: '/r' });
    const status = await git(args, result.ctx);
    const native = oracle(...args);
    expect({ status, stderr: result.err() }, args.join(' ')).toEqual({
      status: native.status,
      stderr: native.stderr,
    });
    if (args[1] === 'pop' && native.stdout.includes('The stash entry is kept')) {
      expect(result.out()).toContain(native.stdout.trimEnd().split('\n').at(-1));
    }
    return result.out();
  };
  await run('init', '-b', 'main');
  const seed = async () => {
    write('first', 'one');
    write('last', 'two');
    await run('add', '.');
    await run('commit', '-m', 'base');
  };
  return { write, run, seed, disk, cwd, oracle };
}

it('stash refusals match Git for unborn HEAD and empty or out-of-range selectors', async () => {
  const { run, seed, write } = await pair();
  await run('stash', 'push');
  await seed();
  expect(await run('stash', 'push')).toBe('No local changes to save\n');
  for (const op of ['pop', 'apply', 'drop']) {
    await run('stash', op);
    await run('stash', op, 'stash@{0}');
  }
  write('last', 'change');
  await run('stash', 'push', '-m', 'save');
  for (const op of ['pop', 'apply', 'drop']) await run('stash', op, 'stash@{1}');
});

it.each(['apply', 'pop'])(
  '%s rejects an overwrite before changing any path or dropping the entry',
  async (op) => {
    const { write, run, seed, disk } = await pair();
    await seed();
    write('first', 'new');
    write('last', 'also new');
    await run('stash', 'push', '-m', 'save');
    write('last', 'local');
    const before = await run('stash', 'list');
    await run('stash', op);
    expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('one');
    expect(Buffer.from(disk.readFileBytesSync('/r/last')).toString()).toBe('local');
    expect(await run('stash', 'list')).toBe(before);
  },
);

it('an untracked collision keeps all paths and the selected stash', async () => {
  const { write, run, seed, disk } = await pair();
  await seed();
  write('first', 'new');
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push', '-m', 'save');
  write('extra', 'local');
  const before = await run('stash', 'list');
  await run('stash', 'pop');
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
  const { write, run, seed, disk, cwd } = await pair();
  await seed();
  write('first', 'new');
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push', '-m', 'save');
  mkdirSync(join(cwd, 'extra'));
  disk.mkdirSync('/r/extra', {});
  write('extra/local', 'local');
  const before = await run('stash', 'list');
  await run('stash', 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('one');
  expect(Buffer.from(disk.readFileBytesSync('/r/extra/local')).toString()).toBe('local');
  expect(await run('stash', 'list')).toBe(before);
});

it('reports tracked and untracked collisions together', async () => {
  const { write, run, seed } = await pair();
  await seed();
  write('first', 'new');
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push');
  write('extra', 'local');
  write('first', 'local');
  await run('stash', 'apply');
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
