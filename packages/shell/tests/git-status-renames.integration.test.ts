import { beforeAll, expect, it } from 'vitest';
import { Repo, base, native, session } from './_host-git.ts';

const text = 'one\ntwo\nthree\nfour\nfive\n';
beforeAll(() => {
  const r = new Repo(base).mkdir('.').git('init', '-qb', 'main');
  r.write('a b', 'space\n')
    .write('dir/old', text)
    .write('empty', '')
    .write('gone', '1\n')
    .git('add', '.')
    .git('commit', '-qm', 'base');
});
const move = (r: Repo) =>
  r
    .git('mv', 'dir/old', 'dir/new')
    .git('mv', 'a b', 'new name')
    .git('mv', 'empty', 'moved')
    .git('mv', 'gone', 'tab\tname');
const views = [
  ['status'],
  ['status', '-s'],
  ['status', '--porcelain'],
  ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all'],
  ['status', '-uno'],
  ['status', '-s', '--no-renames'],
];
it('status after git mv, a further edit, a removal and a recreation', async () => {
  const { git, rifty } = await session(
    (r) => move(r).write('new name', 'edit\n').rm('tab\tname').write('gone', 'untracked\n'),
    [
      ...views,
      ['status', '-s', '--', 'dir/new'],
      ['status', '--porcelain', '--', 'empty'],
      ['status', '--porcelain', '--', 'dir'],
      ['status', '--porcelain', '--', '.', ':!dir/new'],
    ],
  );
  expect(rifty.said).toEqual(git.said);
});
it('relative to a nested cwd, with a staged edit in the destination', async () => {
  const { git, rifty } = await session(
    (r) => move(r).write('dir/new', `${text}extra\n`).git('add', 'dir/new'),
    views,
    'dir',
  );
  expect(rifty.said).toEqual(git.said);
});
it('diff.renames, status.renames and --no-renames take precedence in that order', async () => {
  const { git, rifty } = await session(move, [
    ['config', 'diff.renames', 'false'],
    ['status', '-s'],
    ['config', 'status.renames', 'true'],
    ['status', '-s'],
    ['status', '-s', '--no-renames'],
    ['config', 'status.renames', 'false'],
    ['status', '--porcelain'],
    ['status', '--porcelain', '--renames'],
  ]);
  expect(rifty.said).toEqual(git.said);
});
it('an unmerged path is separate from renamed, staged and unstaged rows', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.git('checkout', '-qb', 'topic')
        .write('gone', 'theirs\n')
        .git('commit', '-qam', 'theirs')
        .git('checkout', '-q', 'main')
        .write('gone', 'ours\n')
        .git('commit', '-qam', 'ours')
        .fails('merge', 'topic')
        .git('mv', 'dir/old', 'dir/new')
        .write('a b', 'edit\n');
    },
    [...views, ['status', '--', 'gone'], ['status', '--', 'dir'], ['add', 'gone'], ['status']],
  );
  expect(rifty.said).toEqual(git.said);
});
it('past the rename limit status lists both sides without a word', async () => {
  const { git, rifty } = await session(
    (r) => r.rm('gone').rm('dir/old').write('n1', 'x\n').write('n2', 'y\n').git('add', '-A'),
    [
      ['config', 'diff.renameLimit', '1'],
      ['status'],
      ['status', '--porcelain'],
      ['diff', '--cached', '--name-status'],
    ],
  );
  expect(rifty.said).toEqual(git.said);
});
it.each(['added', 'deleted'])(
  'a file %s with nothing left to pair it with is not read',
  async (side) => {
    const lost = ['update-index', '--add', '--cacheinfo', `100644,${'1'.repeat(40)},lost`];
    const { git, rifty } = await session(
      (r) => {
        if (side === 'added') r.git('mv', 'gone', 'here').git(...lost);
        else {
          // A commit with a file whose object is not there.
          r.git(...lost);
          const tree = native(r.dir, ['write-tree', '--missing-ok']).out.trim();
          const commit = native(r.dir, ['commit-tree', tree, '-m', 'lost']).out.trim();
          r.git('update-ref', 'HEAD', commit).git('rm', '-q', '--cached', 'lost');
          r.git('mv', 'gone', 'here');
        }
      },
      [
        ['diff', '--cached', '--name-status'],
        ['status', '--porcelain'],
      ],
    );
    expect(git.said).toMatchObject([{ code: 0 }, { code: 0 }]);
    expect(rifty.said).toEqual(git.said);
  },
);
