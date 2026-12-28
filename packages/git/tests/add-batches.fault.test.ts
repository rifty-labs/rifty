/** `add` of many files: how often the index is written, and what a failure says. */
import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { makeGit, vfsToGitFs } from '../src/index.ts';

const KB = 1024;

async function repo(sizes: readonly number[]) {
  const disk = new MemoryFsSync();
  const inner = vfsToGitFs(disk).promises;
  const failing = new Map<string, Error>();
  let indexWrites = 0;
  let onObject = (): void => {};
  const promises: typeof inner = {
    ...inner,
    async readFile(path, opts) {
      const failure = failing.get(path);
      if (failure) throw failure;
      return inner.readFile(path, opts);
    },
    async writeFile(path, data, opts) {
      if (path === '/r/.git/index') {
        indexWrites++;
        const failure = failing.get('index');
        if (failure) throw failure;
      }
      if (path.includes('/objects/')) onObject();
      if (failing.has('objects') && path.includes('/objects/')) {
        throw new VfsError('EDQUOT', path, 'no space');
      }
      return inner.writeFile(path, data, opts);
    },
  };
  const g = makeGit({ fs: { promises }, dir: '/r' });
  disk.mkdirSync('/r/d', { recursive: true });
  await g.init();
  const names = sizes.map((size, n) => {
    disk.writeFileSync(`/r/d/${n}`, new Uint8Array(size).fill(n));
    return `d/${n}`;
  });
  indexWrites = 0;
  const then = (change: () => void): void => {
    onObject = change;
  };
  return { disk, failing, g, names, onObject: then, written: () => indexWrites };
}
const failed = (run: Promise<unknown>) =>
  run.then(
    () => undefined,
    (error: unknown) => error,
  );

it('writes the index once for up to 100 files, named as a directory or one by one', async () => {
  for (const [files, writes] of [
    [100, 1],
    [101, 2],
  ] as const) {
    for (const list of [false, true]) {
      const { g, names, written } = await repo(new Array(files).fill(1));
      await g.add(list ? names : 'd');
      expect(await g.listFiles()).toHaveLength(files);
      expect(written()).toBe(writes);
    }
  }
}, 20_000);

it.each([false, true])('writes all removals once (named: %s)', async (named) => {
  const { disk, g, names, written } = await repo(new Array(101).fill(1));
  disk.writeFileSync('/r/keep', new Uint8Array(1));
  await g.add('.');
  disk.rmSync('/r/d', { recursive: true });
  const before = written();
  await g.add(named ? names : 'd');
  expect(await g.listFiles()).toEqual(['keep']);
  expect(written() - before).toBe(1);
  await g.add([]);
  expect(written() - before).toBe(1);
});

it('[fault: observable-order] removes the old file and its sibling before adding a child', async () => {
  const { disk, g, written } = await repo([1, 1]);
  await g.add('d');
  disk.rmSync('/r/d', { recursive: true });
  disk.mkdirSync('/r/d/0', { recursive: true });
  disk.writeFileSync('/r/d/0/child', new Uint8Array(1));
  const before = written();
  await g.add(['d/0/child', 'd/1']);
  expect(await g.listFiles()).toEqual(['d/0/child']);
  expect(written() - before).toBe(2);
});

it('[fault: quota-perm-fail] a refused removal write keeps the index and stops additions', async () => {
  const { disk, failing, g, names, onObject } = await repo([1, 1]);
  await g.add('d');
  disk.rmSync('/r/d', { recursive: true });
  disk.writeFileSync('/r/new', new Uint8Array(2));
  const quota = new VfsError('EDQUOT', '/r/.git/index', 'no space');
  failing.set('index', quota);
  let objects = 0;
  onObject(() => objects++);
  expect(await failed(g.add('.'))).toBe(quota);
  expect(objects).toBe(0);
  expect(await g.listFiles()).toEqual(names);
});

it('reads no more than 1 MB together, and a larger file alone', async () => {
  const { g, written } = await repo([600 * KB, 424 * KB, 1, 2000 * KB, 1]);
  await g.add('d');
  expect(await g.listFiles()).toHaveLength(5);
  // 600 + 424, 1, 2000, 1
  expect(written()).toBe(4);
}, 20_000);

it('[fault: quota-perm-fail] several unreadable files fail as one does, and stage nothing', async () => {
  const { failing, g, names } = await repo([1, 1, 1]);
  const eio = (n: number) => new VfsError('EIO', `/r/d/${n}`, `unreadable ${n}`);
  const failures = [eio(1), eio(2)] as const;
  for (const failure of failures) failing.set(failure.path, failure);
  expect(await failed(g.add(names))).toBe(failures[0]);
  expect(await g.listFiles()).toEqual([]);
});

it('[fault: quota-perm-fail] several objects that cannot be written fail as one does', async () => {
  for (const sizes of [[1], [1, 2, 3]]) {
    const { failing, g } = await repo(sizes);
    failing.set('objects', new Error());
    await expect(g.add('d')).rejects.toMatchObject({ code: 'EDQUOT', message: 'no space' });
    expect(await g.listFiles()).toEqual([]);
  }
});

it('a path nobody has fails before anything is staged', async () => {
  const { g, names } = await repo([1, 1]);
  await g.add('d/0');
  await expect(g.add([...names, 'none'])).rejects.toThrow('none');
  expect(await g.listFiles()).toEqual(['d/0']);
});

// git ends with 128 and stages nothing. A directory in the batch would come in whole, ignored files too.
it.each([false, true])(
  '[fault: observable-order] a file that becomes a directory meanwhile keeps its entry (named: %s)',
  async (named) => {
    const { disk, g, names, onObject } = await repo(new Array(101).fill(1));
    disk.writeFileSync('/r/.gitignore', new TextEncoder().encode('*.log\n'));
    // The last in either order.
    await g.add('d/99');
    const list = names.filter((name) => name !== 'd/99').concat('d/99');
    disk.writeFileSync('/r/d/99', new Uint8Array(1));
    onObject(() => {
      onObject(() => {});
      disk.rmSync('/r/d/99', {});
      disk.mkdirSync('/r/d/99/.git', { recursive: true });
      for (const name of ['k.log', 'new', '.git/HEAD'])
        disk.writeFileSync(`/r/d/99/${name}`, new Uint8Array(1));
    });
    await expect(g.add(named ? list : 'd')).rejects.toThrow("'/r/d/99' became a directory");
    const staged = await g.listFiles();
    expect(staged.filter((path) => path.startsWith('d/99'))).toEqual(['d/99']);
  },
);
