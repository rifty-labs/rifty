import { execFileSync } from 'node:child_process';
import { beforeAll, expect, it } from 'vitest';
import { Repo, base, native, root, session } from './_host-git.ts';

beforeAll(() => {
  const r = new Repo(base).mkdir('.').git('init', '-qb', 'main');
  for (const name of ['a', 'dir/first', 'z']) r.write(name, 'base\n');
  r.git('add', '.').git('commit', '-qm', 'base');
});

const names = [
  'both deleted',
  'added ours',
  'dir/removed',
  'dir/added',
  'tab\tfile',
  'both\nadded',
  'é',
];
function stages(r: Repo, present: boolean) {
  const oid = native(r.dir, ['rev-parse', 'HEAD:a']).out.trim();
  const lines = names.flatMap((name, i) => {
    if (present) r.write(name, 'in worktree\n');
    return [1, 2, 3]
      .filter((stage) => ((i + 1) & (1 << (stage - 1))) !== 0)
      .map((stage) => `100644 ${oid} ${stage}\t${name}\0`);
  });
  execFileSync('git', ['update-index', '-z', '--index-info'], {
    cwd: r.dir,
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
    input: lines.join(''),
  });
  r.write('a', 'unstaged\n').write('z', 'staged\n').git('add', 'z').write('untracked', 'u');
}
const diffs = (paths: string[] = []) =>
  ['--name-only', '--name-status'].flatMap((kind) =>
    [[], ['--cached'], ['--cached', 'HEAD']].flatMap((scope) =>
      [[], ['-z']].map((termination) => [
        'diff',
        ...scope,
        kind,
        '--diff-filter=U',
        ...termination,
        ...paths,
      ]),
    ),
  );
it.each([true, false])(
  'seven conflict stage combinations, working files present %s',
  async (present) => {
    const { git, rifty } = await session(
      (r) => stages(r, present),
      [
        ['status'],
        ['status', '-uno'],
        ...names.map((path) => ['status', '--', path]),
        ['status', '--porcelain'],
        ['status', '--porcelain', '-uno'],
        ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all'],
        ['--no-pager', 'status', '--porcelain', '--untracked-files=no'],
        ['status', '--short', '-z'],
        ['status', '--porcelain', '--', 'dir'],
        ['status', '--porcelain', '-uno', '-z', '--', 'dir', 'a'],
        ...diffs(),
        ...diffs(['--', 'dir', 'a']),
        ['diff', '--name-only', '--diff-filter=U', '--', 'z'],
        ['diff', '--name-only', '--diff-filter=U', 'HEAD'],
      ],
    );
    expect(git.said.every((row) => (row as { code: number }).code === 0)).toBe(true);
    expect(rifty.said).toEqual(git.said);
  },
);
it('a subdirectory and an excluded path filter conflicts by repository path', async () => {
  const { git, rifty } = await session(
    (r) => stages(r, true),
    [
      ['status', '--porcelain', '--', '.'],
      ['status', '--porcelain', '--', '.', ':!added'],
      ['status', '-s', '--', '.'],
      ...diffs(['--', '.', ':!added']),
    ],
    'dir',
  );
  expect(rifty.said).toEqual(git.said);
});
it('after a real merge conflict, resolution removes the U row but patch output remains guarded until then', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.git('checkout', '-qb', 'topic').write('a', 'theirs\n').git('commit', '-qam', 'topic');
      r.git('checkout', '-q', 'main')
        .write('a', 'ours\n')
        .git('commit', '-qam', 'main')
        .fails('merge', 'topic');
    },
    [
      ['diff'],
      ['diff', '--cached'],
      ['diff', '--name-only'],
      ['diff', '--name-status', '--diff-filter=UM'],
      ['diff', '--name-only', '--diff-filter=U'],
      ['status', '--porcelain'],
      ['add', 'a'],
      ['diff', '--name-only', '--diff-filter=U'],
      ['status', '--porcelain'],
    ],
  );
  expect(rifty.said.slice(0, 4)).toMatchObject(
    Array.from({ length: 4 }, () => ({
      code: 128,
      out: '',
      err: expect.stringContaining('git.diff.unmerged'),
    })),
  );
  expect(rifty.said.slice(4)).toEqual(git.said.slice(4));
});
it('a conflict of a submodule answers to `sub/`', async () => {
  const { git, rifty } = await session(
    (r) => {
      const input = [1, 2, 3].map((n) => `160000 ${`${n}`.repeat(40)} ${n}\tsub\n`).join('');
      execFileSync('git', ['update-index', '--index-info'], { cwd: r.dir, input });
    },
    [['sub'], ['sub/'], ['.', ':!sub/']].flatMap((paths) => [
      ['status', '--', ...paths],
      ['status', '--porcelain', '--', ...paths],
      ['diff', '--name-only', '--diff-filter=U', '--', ...paths],
      ['diff', '--cached', '--name-status', '--diff-filter=U', '--', ...paths],
    ]),
  );
  expect(rifty.said).toEqual(git.said);
});
