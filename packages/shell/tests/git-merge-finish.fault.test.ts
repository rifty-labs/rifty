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
