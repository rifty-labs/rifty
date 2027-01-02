/** Faults of the reads `[include]` asks for: each stops the command with itself, and nothing is written. */
import { VfsError } from '@riftydev/vfs';
import { expect, it } from 'vitest';
import { makeGit } from '../src/git.ts';
import { gitFsOf, memoryVfs } from './memory-fs.ts';

const author = { name: 'T', email: 't@example.com', timestamp: 1_600_000_000, timezoneOffset: 0 };
const CASES = {
  'the included file': ['[include]\n\tpath = x\n', 'readFile', '/r/.git/x'],
  'HEAD for onbranch:': ['[includeIf "onbranch:**"]\n\tpath = x\n', 'readFile', '/r/.git/HEAD'],
  'HOME for gitdir:~/': ['[includeIf "gitdir:~/"]\n\tpath = x\n', 'realpath', '/home'],
  'a file where urls are gathered': [
    '[includeIf "hasconfig:remote.*.url:**"]\n\tpath = x\n',
    'readFile',
    '/r/.git/x',
  ],
} as const;

it.each(Object.entries(CASES))('[fault: quota-perm-fail] %s', async (_, [config, verb, path]) => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  await vfs.mkdir('/home');
  const fs = gitFsOf(vfs);
  const g = makeGit({ fs, dir: '/r', home: '/home' });
  await g.init();
  const head = await g.commit({ message: 'one', author, committer: author });
  const own = new TextDecoder().decode(await vfs.readFile('/r/.git/config'));
  await vfs.writeFile('/r/.git/config', own + config);
  await vfs.writeFile('/r/.git/x', '[a]\n\tv = x\n');
  await vfs.writeFile('/r/f', '1');
  const failure = new VfsError('EIO', path, 'read failed');
  const whole = { ...fs.promises };
  const call = whole[verb] as (at: string, ...rest: unknown[]) => Promise<unknown>;
  Object.assign(fs.promises, {
    [verb]: async (at: string, ...rest: unknown[]) => {
      if (at === path) throw failure;
      return call(at, ...rest);
    },
  });
  await expect(g.getConfig('a.v')).rejects.toBe(failure);
  await expect(g.add('f')).rejects.toBe(failure);
  Object.assign(fs.promises, whole);
  expect(await g.resolveRef('HEAD')).toBe(head);
  expect(await g.listFiles()).toEqual([]);
});
