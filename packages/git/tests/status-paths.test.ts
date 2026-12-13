import { VfsError } from '@riftydev/vfs';
import { expect, it, vi } from 'vitest';
import { makeGit, pathspecMatch } from '../src/index.ts';
import { gitFsOf, memoryVfs, syncOf } from './memory-fs.ts';

const author = { name: 'T', email: 't@e.com', timestamp: 1_600_000_000, timezoneOffset: 0 };

async function repo() {
  const vfs = memoryVfs();
  await vfs.mkdir('/r/pkg/sub', { recursive: true });
  const git = makeGit({ fs: gitFsOf(vfs), dir: '/r' });
  await git.init();
  for (const path of ['a', 'ab', 'a-other', 'pkg/sub/index.js', 'pkg/keep', 'pkg-old']) {
    await vfs.writeFile(`/r/${path}`, path);
    await git.add(path);
  }
  return { git, vfs };
}

it('returns full matrix rows in order for literal paths and subtrees, before and after commit', async () => {
  const { git, vfs } = await repo();
  const check = async () => {
    const all = await git.status();
    expect(await git.status({})).toEqual(all);
    for (const filepaths of [
      [],
      ['.'],
      [''],
      ['/'],
      ['./'],
      ['a'],
      ['ab'],
      ['a///'],
      ['pkg/'],
      ['pkg/sub/index.js'],
      ['pkg', 'a', 'pkg/sub', 'a', 'missing'],
      ['missing'],
      ['/pkg'],
      ['pkg//sub'],
      ['./pkg'],
      ['pkg/../a'],
      ['pkg/.'],
      ['pkg/*'],
      ['*.js'],
      ['.git'],
      ['pkg/log'],
    ]) {
      const expected = all.filter(
        ({ filepath }) =>
          !filepaths.length || filepaths.some((path) => pathspecMatch(filepath, path)),
      );
      expect(await git.status({ filepaths }), JSON.stringify(filepaths)).toEqual(expected);
    }
  };
  await check();
  await git.commit({ message: 'base', author });
  await vfs.writeFile('/r/.gitignore', 'pkg/log\n');
  await vfs.writeFile('/r/pkg/log', 'x');
  await vfs.writeFile('/r/pkg/*', 'literal');
  await vfs.writeFile('/r/pkg/sub/new.js', 'new');
  await vfs.writeFile('/r/a', 'staged');
  await git.add('a');
  await vfs.writeFile('/r/a', 'mixed');
  await git.remove('ab');
  await vfs.writeFile('/r/ab', 'recreated');
  await vfs.rm('/r/pkg/sub/index.js');
  await check();
});

// Fault class: reorder. The caller owns the array again while the facade FIFO drains.
it('takes its scope at call time and propagates the exact storage error', async () => {
  const { git, vfs } = await repo();
  const filepaths = ['a'];
  const full = git.status();
  const selected = git.status({ filepaths });
  filepaths[0] = 'ab';
  expect(await selected).toEqual((await full).filter((entry) => entry.filepath === 'a'));

  const disk = syncOf(vfs);
  const readdir = disk.readdirSync.bind(disk);
  const failure = new VfsError('EACCES', '/r/pkg/sub');
  const reads = vi.spyOn(disk, 'readdirSync').mockImplementation((path) => {
    if (path === failure.path) throw failure;
    return readdir(path);
  });
  await expect(git.status({ filepaths: ['pkg/sub/index.js'] })).rejects.toBe(failure);
  reads.mockRestore();
  expect(await git.status({ filepaths: ['pkg/sub'] })).toEqual(
    (await full).filter((entry) => entry.filepath.startsWith('pkg/sub/')),
  );
});
