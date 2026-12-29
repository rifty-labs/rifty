import { VfsError, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { started } from './_git-in-progress.ts';

afterEach(() => resetSyncMirror());

it.each(['refs/heads/main', 'MERGE_HEAD', 'MERGE_MSG', 'AUTO_MERGE'])(
  'git merge --continue with storage failure on %s',
  async (file) => {
    const repo = await started('merge', true);
    const { disk, env, state, reread } = repo;
    const shell = new Shell({ cwd: '/r', env });
    const before = state();
    const fail = (path: string) => {
      if (path === `/r/.git/${file}`) throw new VfsError('EIO', path);
    };
    const { writeFileSync, rmSync } = disk;
    disk.writeFileSync = (path, bytes, mode) => {
      fail(path);
      return writeFileSync.call(disk, path, bytes, mode);
    };
    disk.rmSync = (path, options) => {
      fail(path);
      return rmSync.call(disk, path, options);
    };
    const first = await shell.run('git merge --continue');
    disk.writeFileSync = writeFileSync;
    disk.rmSync = rmSync;
    expect(first.exitCode).not.toBe(0);
    expect(state().files).toEqual(before.files);
    expect(state().index).toEqual(before.index);
    const moved = file !== 'refs/heads/main';
    if (moved) {
      const head = new TextDecoder().decode(state().main).trim();
      expect(first.stderr).toContain(`the commit ${head} is made`);
    } else {
      expect(state().main).toEqual(before.main);
      expect(disk.existsSync('/r/.git/MERGE_HEAD')).toBe(true);
    }
    const retry = await shell.run('git merge --continue');
    expect(retry.exitCode === 0).toBe(!moved);
    const parents = reread('log', '-1', '--format=%P').stdout.trim().split(' ');
    expect(parents).toEqual(repo.oracle('rev-parse', 'main', 'side').stdout.trim().split('\n'));
  },
);

it.each([
  ['reset --hard', 'MERGE_HEAD'],
  ['reset --hard', 'MERGE_MSG'],
  ['reset', 'MERGE_HEAD'],
  ['stash push', 'MERGE_HEAD'],
  ['stash push', 'MERGE_MSG'],
])('git %s that cannot delete %s ends the merge when repeated', async (command, file) => {
  const { disk, env, reread, oracle } = await started('merge', true);
  const shell = new Shell({ cwd: '/r', env });
  const { rmSync } = disk;
  disk.rmSync = (path, options) => {
    if (path === `/r/.git/${file}`) throw new VfsError('EIO', path);
    return rmSync.call(disk, path, options);
  };
  const first = await shell.run(`git ${command}`);
  disk.rmSync = rmSync;
  expect(first.exitCode).not.toBe(0);
  expect(first.stderr).toContain('EIO');
  expect((await shell.run(`git ${command}`)).exitCode).toBe(0);
  expect(disk.existsSync('/r/.git/MERGE_HEAD')).toBe(false);
  if (command === 'stash push') expect(reread('show', 'stash@{0}:a').stdout).toBe('resolved\n');
  expect((await shell.run('git commit --allow-empty -m next')).exitCode).toBe(0);
  expect(reread('log', '-1', '--format=%P')).toEqual(oracle('rev-parse', 'main'));
});

it('the way out of a merge whose commit is made keeps later work', async () => {
  const { disk, env, write, reread } = await started('merge', true);
  const shell = new Shell({ cwd: '/r', env });
  const { rmSync } = disk;
  disk.rmSync = (path, options) => {
    if (path === '/r/.git/MERGE_HEAD') throw new VfsError('EIO', path);
    return rmSync.call(disk, path, options);
  };
  expect((await shell.run('git commit -m merged')).stderr).toContain('is made');
  disk.rmSync = rmSync;
  write('late', 'new work\n');
  await shell.run('git add late');
  const refused = await shell.run('git commit -m late');
  expect(refused.exitCode).toBe(128);
  const [way] = refused.stderr.match(/git reset/) ?? [];
  expect((await shell.run(way ?? 'false')).exitCode).toBe(0);
  expect((await shell.run('git add late && git commit -m late')).exitCode).toBe(0);
  expect(reread('show', 'HEAD:late').stdout).toBe('new work\n');
  expect(reread('log', '-1', '--format=%P').stdout.trim().split(' ')).toHaveLength(1);
});
