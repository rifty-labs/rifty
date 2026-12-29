import { VfsError, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { checkOperation, started } from './_git-in-progress.ts';

afterEach(() => resetSyncMirror());

it.each([
  'a',
  'b',
  '.git/index',
  '.git/MERGE_MSG',
  '.git/AUTO_MERGE',
  '.git/MERGE_HEAD',
  'rollback',
])('restores files, stages and merge state after failed abort at %s', async (file) => {
  const repo = await started();
  const { disk, env, state } = repo;
  const before = state();
  const shell = new Shell({ cwd: '/r', env });
  let failed = false;
  const fail = (path: string) => {
    const hit = file === 'rollback' ? (failed ? 'a' : 'b') : file;
    if (path === `/r/${hit}` && (!failed || file === 'rollback')) {
      failed = true;
      throw new VfsError('EIO', path);
    }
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
  const out = await shell.run('git merge --abort');
  disk.writeFileSync = writeFileSync;
  disk.rmSync = rmSync;
  expect(failed).toBe(true);
  expect(out.exitCode).not.toBe(0);
  expect(out.stderr).toContain('EIO');
  if (file === 'rollback') {
    expect(out.stderr).toContain('rollback');
    expect(out.stderr).toContain('/r/a');
  } else {
    const current = state();
    expect({ ...current, index: Buffer.from(current.index) }).toEqual({
      ...before,
      index: Buffer.from(before.index),
    });
    checkOperation(repo);
    expect((await shell.run('git merge --abort')).exitCode).toBe(0);
  }
});
