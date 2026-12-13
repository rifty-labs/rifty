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
  // This fixture owns every worktree entry and uses unambiguous names.
  const pruned = makeGit({ fs: gitFsOf(vfs), dir: '/r', canPruneStatus: () => true });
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
      ['link'],
      ['link/keep'],
    ]) {
      const expected = all.filter(
        ({ filepath }) =>
          !filepaths.length || filepaths.some((path) => pathspecMatch(filepath, path)),
      );
      expect(await git.status({ filepaths }), JSON.stringify(filepaths)).toEqual(expected);
      expect(await pruned.status({ filepaths }), JSON.stringify(filepaths)).toEqual(expected);
    }
  };
  await check();
  await git.commit({ message: 'base', author });
  await vfs.writeFile('/r/.gitignore', 'pkg/log\n');
  await vfs.writeFile('/r/pkg/log', 'x');
  syncOf(vfs).symlinkSync('pkg', '/r/link');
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

// Upstream joins a POSIX backslash as a separator. A sibling can contribute a row.
it('filters the full answer unless the owner proves the walk prunable inside the FIFO', async () => {
  const { git, vfs } = await repo();
  const fs = gitFsOf(vfs);
  const filepaths = ['pkg/sub/index.js'];
  const proof = vi.fn(() => false);
  const scoped = makeGit({ fs, dir: '/r', canPruneStatus: proof });
  for (const committed of [false, true]) {
    if (committed) await git.commit({ message: 'base', author });
    const alias = '/r/other/..\\pkg\\sub\\index.js';
    await vfs.mkdir('/r/other', { recursive: true });
    await vfs.writeFile(alias, 'alias');
    const all = await scoped.status();
    const expected = all.filter((e) => e.filepath === filepaths[0]);
    expect(expected).toHaveLength(2);
    expect(await git.status({ filepaths })).toEqual(expected);
    proof.mockClear();
    const pending = scoped.status({ filepaths });
    expect(proof).not.toHaveBeenCalled();
    expect(await pending).toEqual(expected);
    expect(proof).toHaveBeenCalledOnce();
    proof.mockClear();
    await scoped.status();
    await scoped.status({ filepaths: [] });
    await scoped.status({ filepaths: ['pkg', './'] });
    expect(proof).not.toHaveBeenCalled();
    await vfs.rm(alias);
  }
});

// HEAD joins the child to a drive-relative parent. The index retains its literal name.
it.each(['q:', 'Z:'])(
  'selects %s paths after the entire worktree parent vanishes',
  async (drive) => {
    const { git, vfs } = await repo();
    const parent = `${drive}.`;
    const literal = `${parent}/note`;
    const joined = `${drive}note`;
    await vfs.mkdir(`/r/${parent}`);
    await vfs.writeFile(`/r/${literal}`, 'tracked');
    await git.add(literal);
    await git.commit({ message: 'drive prefix', author });
    await vfs.rm(`/r/${parent}`, { recursive: true });

    // No spelling in the current worktree can tell the host about the HEAD alias.
    const scoped = makeGit({ fs: gitFsOf(vfs), dir: '/r', canPruneStatus: () => true });
    const all = await git.status();
    expect(all).toContainEqual({ kind: 'supported', filepath: joined, status: '100' });
    expect(all).toContainEqual({ kind: 'supported', filepath: literal, status: '003' });
    for (const filepaths of [[literal], [joined], ['a', joined, joined], [drive, parent]]) {
      expect(await scoped.status({ filepaths })).toEqual(
        all.filter((row) => filepaths.some((spec) => pathspecMatch(row.filepath, spec))),
      );
    }
  },
);
