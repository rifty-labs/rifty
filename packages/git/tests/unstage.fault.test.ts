import { expect, it } from 'vitest';
import { makeGit } from '../src/index.ts';
import { resetIndex } from '../src/reset-index.ts';
import { gitFsOf, memoryVfs } from './memory-fs.ts';

async function staged(paths: string[]) {
  const vfs = memoryVfs();
  await vfs.mkdir('/r/d/sub', { recursive: true });
  const repo = { fs: gitFsOf(vfs), dir: '/r' };
  const g = makeGit(repo);
  await g.init();
  for (const path of paths) await vfs.writeFile(`/r/${path}`, path);
  await g.add('.');
  return { g, repo, vfs };
}

it('reset reads the pathspec list a bounded number of times across the whole index', async () => {
  const paths = Array.from({ length: 64 }, (_, i) => `d/${i}`);
  const { g, repo } = await staged([...paths, 'keep']);
  let reads = 0;
  const pathspecs = new Proxy(paths, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const missed: string[] = [];
  await resetIndex(repo, undefined, { pathspecs, noMatch: (s) => missed.push(s) });
  expect(missed).toEqual([]);
  expect(await g.listFiles()).toEqual(['keep']);
  expect(reads).toBeLessThanOrEqual(2 * paths.length);
});

it('[fault: observable-order] misses keep their order and spelling, a throw leaves the index intact', async () => {
  const { g, vfs } = await staged(['d/sub/x', 'd/y', 'keep']);
  const before = await vfs.readFile('/r/.git/index');
  await g.unstage([]);
  expect(await vfs.readFile('/r/.git/index')).toEqual(before);
  const specs = ['d//', 'd/sub', 'missing', 'd/sub/x', 'keep//', 'missing', 'last'];
  const missed: string[] = [];
  const stop = new Error('stop');
  await expect(
    g.unstage(specs, (s) => {
      missed.push(s);
      if (missed.length === 3) throw stop;
    }),
  ).rejects.toBe(stop);
  expect(missed).toEqual(['missing', 'keep//', 'missing']);
  expect(await vfs.readFile('/r/.git/index')).toEqual(before);
  await g.unstage(specs);
  expect(await g.listFiles()).toEqual(['keep']);
});

it('whole-tree specs miss on an empty index and cover all paths otherwise', async () => {
  const { g } = await staged(['d/y', 'keep']);
  const missed: string[] = [];
  const specs = ['.', './', '', '/', 'd/', 'keep', 'missing'];
  await g.unstage(specs, (s) => missed.push(s));
  expect(missed).toEqual(['missing']);
  expect(await g.listFiles()).toEqual([]);
  await g.unstage(specs, (s) => missed.push(s));
  expect(missed).toEqual(['missing', ...specs]);
});
