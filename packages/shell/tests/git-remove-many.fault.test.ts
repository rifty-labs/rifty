import { VfsError } from '@riftydev/vfs';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, vi } from 'vitest';
import { indexOf, pair } from './_git-pair.ts';

afterEach(() => {
  vi.restoreAllMocks();
  resetSyncMirror();
});

const index = '/r/.git/index';

it.each(['rm -r --cached src src/1', 'rm -r src', 'add -u'])(
  '[fault: torn-state] git %s publishes all removals in one index write',
  async (command) => {
    const repo = await pair();
    for (let i = 0; i < 16; i++) repo.write(`src/${i}`, `${i}\n`);
    await repo.both('add', 'src');
    await repo.both('commit', '-m', 'files');
    if (command === 'add -u') repo.remove('src');
    const writes = vi.spyOn(repo.disk, 'writeFileSync');
    const args = command.split(' ');
    const expected = repo.oracle(...args);
    expect(expected.status).toBe(0);
    expect(await repo.rifty(...args)).toEqual(expected);
    expect(indexOf(repo)).toBe(repo.oracle('ls-files', '-s').stdout);
    expect(repo.files()).toEqual(repo.hostFiles());
    expect(writes.mock.calls.filter(([path]) => path === index)).toHaveLength(1);
  },
);

it.each(['rm --cached b a', 'add -u'])(
  '[fault: quota-perm-fail] git %s surfaces a failed index write and keeps the old index',
  async (command) => {
    const { disk, remove, write, rifty, state } = await pair();
    if (command === 'add -u') {
      remove('a');
      remove('b');
      write('c', 'changed\n');
    }
    const before = state();
    const failure = new VfsError('EDQUOT', index);
    const save = disk.writeFileSync.bind(disk);
    vi.spyOn(disk, 'writeFileSync').mockImplementation((path, ...args) => {
      if (path === index) throw failure;
      return save(path, ...args);
    });
    await expect(rifty(...command.split(' '))).rejects.toBe(failure);
    expect(state()).toEqual(before);
  },
);

it('[fault: observable-order] git add -A keeps staged children and replaces a file with a directory', async () => {
  const repo = await pair();
  repo.remove('a');
  repo.write('a/keep', 'staged\n');
  await repo.both('add', 'a');
  repo.remove('b');
  repo.remove('c');
  repo.write('b/new', 'new\n');
  expect(await repo.rifty('add', '-A')).toEqual(repo.oracle('add', '-A'));
  expect(indexOf(repo)).toBe(repo.oracle('ls-files', '-s').stdout);
});
