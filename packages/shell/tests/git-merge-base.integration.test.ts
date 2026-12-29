import { beforeAll, expect, it } from 'vitest';
import { Repo, base, native, session } from './_host-git.ts';

beforeAll(() => {
  new Repo(base)
    .mkdir('.')
    .git('init', '-qb', 'main')
    .write('packages/a/file', 'first\n')
    .write('packages/b/file', 'other\n')
    .git('add', '.')
    .git('commit', '-qm', 'base')
    .git('tag', '-m', 'note', 'start')
    .git('branch', 'feature')
    .git('commit', '--allow-empty', '-qm', 'main')
    .git('switch', '-q', 'feature')
    .git('commit', '--allow-empty', '-qm', 'feature');
});

const mb = (...args: string[]) => ['merge-base', ...args];
const oid = (name: string) => native(base, ['rev-parse', name]).out.trim();

it('finds the fork, peels tags, and answers ancestry with just the exit code', async () => {
  const { rifty, git } = await session(
    (r) => r.git('pack-refs', '--all'),
    [
      mb('main', 'HEAD'),
      mb('--all', 'start', '@'),
      mb('HEAD', 'HEAD'),
      mb(oid('HEAD').slice(0, 8), 'main~'),
      mb('--is-ancestor', 'start', 'HEAD'),
      mb('--is-ancestor', 'HEAD', 'start'),
      mb('--is-ancestor', 'main', 'HEAD'),
      mb('--is-ancestor', 'HEAD', 'HEAD'),
    ],
  );
  expect(rifty).toEqual(git);
});

it('reports missing objects, non-commits and invalid invocations', async () => {
  const { rifty, git } = await session(
    (r) => r,
    [
      mb('missing', 'HEAD'),
      mb('HEAD', 'other'),
      mb('--is-ancestor', 'HEAD~9', 'main'),
      mb('1'.repeat(40), 'HEAD'),
      mb(oid('HEAD:packages/a/file'), 'HEAD'),
      mb('HEAD'),
      mb('--is-ancestor', 'main'),
      mb('--is-ancestor', 'main', 'HEAD', 'start'),
      mb('--unknown', 'HEAD', 'main'),
      mb('--is-ancestor', '--all', 'main', 'HEAD'),
    ],
  );
  expect(rifty).toEqual(git);
});

it('prints one or all best bases after cross merges', async () => {
  const { rifty, git } = await session(
    (r) =>
      r
        .git('branch', 'other', 'HEAD')
        .git('merge', '-qm', 'left', 'main')
        .git('switch', '-q', 'main')
        .git('merge', '-qm', 'right', 'other'),
    [mb('feature', 'main'), mb('--all', 'feature', 'main'), mb('main', 'feature', '-a')],
  );
  expect(rifty).toEqual(git);
});

it('stops at shallow boundaries even with the common parent on disk', async () => {
  const { rifty, git } = await session(
    (r) => r.write('.git/shallow', `${oid('main')}\n`),
    [
      mb('main', 'HEAD'),
      mb('--all', 'HEAD', 'main'),
      mb('--is-ancestor', 'start', 'main'),
      mb('main~', 'HEAD'),
    ],
  );
  expect(rifty).toEqual(git);
});

it('has no output for unrelated histories', async () => {
  const { rifty, git } = await session(
    (r) => r.git('checkout', '-q', '--orphan', 'unrelated').git('commit', '-qm', 'new'),
    [mb('main', 'HEAD'), mb('--all', 'main', 'HEAD'), mb('--is-ancestor', 'HEAD', 'main')],
  );
  expect(rifty).toEqual(git);
});

it('lists paths from the root against the worktree, including edits outside cwd', async () => {
  const { rifty, git } = await session(
    (r) =>
      r
        .write('packages/a/file', 'edit\n')
        .write('packages/b/file', 'staged\n')
        .git('add', 'packages/b/file')
        .write('packages/b/file', 'other\n')
        .write('.changeset/new.md', 'added\n')
        .git('add', '.changeset/new.md')
        .write('untracked', 'no\n'),
    [
      ['rev-parse', '--show-cdup'],
      ['diff', '--name-only', '--no-relative', oid('HEAD~')],
    ],
    'packages/b',
  );
  expect(rifty).toEqual(git);
});

it('refuses other modes and more than two tips by name', async () => {
  const { rifty } = await session(
    (r) => r,
    [
      mb('--fork-point', 'main'),
      mb('--octopus', 'main', 'HEAD'),
      mb('--independent', 'HEAD'),
      mb('main', 'HEAD', 'start'),
    ],
  );
  expect(rifty.said).toMatchObject(
    ['fork-point', 'octopus', 'independent', 'args'].map((name) => ({
      code: 128,
      out: '',
      err: expect.stringContaining(`git.merge-base.${name}`),
    })),
  );
});

it('checks arity before resolving an unborn HEAD', async () => {
  const { rifty, git } = await session(
    (r) => r.git('checkout', '-q', '--orphan', 'empty'),
    [mb('HEAD'), mb('HEAD', 'main')],
  );
  expect(rifty).toEqual(git);
});

it('reads the branch point in pre-commit while the index is locked', async () => {
  const { rifty, git } = await session(
    (r) =>
      r
        .write('.git/hooks/pre-commit', '#!/bin/sh\ngit merge-base main HEAD\n')
        .chmod('.git/hooks/pre-commit', 0o755)
        .write('packages/a/file', 'next\n'),
    [['commit', '-am', 'next']],
  );
  expect(rifty).toEqual(git);
});

it('filters one tree against the files on disk after pairing renames', async () => {
  const names = ['diff', '--name-only', '--no-relative'];
  const ref = oid('HEAD');
  const { rifty, git } = await session(
    (r) =>
      r
        .git('mv', 'packages/a/file', 'moved')
        .write('moved', 'first\nmore\n')
        .rm('packages/b/file')
        .write('added', 'added\n')
        .git('add', 'added')
        .write('untracked', 'other\n'),
    [
      [...names, ref],
      [...names, '--diff-filter=d', ref],
      [...names, '--diff-filter=R', 'HEAD'],
      [...names, '--diff-filter=D', ref],
      [...names, '--diff-filter=ACM', 'main'],
      [...names, '--diff-filter=d', ref, '--', '../../moved'],
      ['-c', 'diff.renames=false', ...names, '--diff-filter=A', ref],
      ['diff', '--name-status', '--diff-filter=R', '-z', ref],
    ],
    'packages/b',
  );
  expect(rifty).toEqual(git);
});

it('compares the chosen commit with unstaged edits, even when the index says otherwise', async () => {
  const { rifty, git } = await session(
    (r) =>
      r
        .write('packages/a/file', 'committed\n')
        .git('commit', '-qam', 'edit')
        .write('packages/b/file', 'staged\n')
        .git('add', 'packages/b/file')
        .write('packages/b/file', 'other\n')
        .write('packages/a/file', 'first\n'),
    ['HEAD', 'main', oid('main')].map((ref) => [
      'diff',
      '--name-only',
      '--diff-filter=d',
      '--no-relative',
      ref,
    ]),
  );
  expect(rifty).toEqual(git);
});

it('names a file that became a link to the same text', async () => {
  const { rifty, git } = await session(
    (r) =>
      r
        .write('packages/a/pointer', 'file')
        .git('add', '.')
        .git('commit', '-qm', 'pointer')
        .rm('packages/a/pointer')
        .link('file', 'packages/a/pointer'),
    [
      ['diff', '--name-status', 'HEAD'],
      ['diff', '--name-only', '--diff-filter=d', '--no-relative', 'HEAD'],
    ],
  );
  expect(rifty).toEqual(git);
});

// The commands of `storybook dev` 11.1.2. `status` shows a rename otherwise (backlog shell/git-status-other-forms).
it.each<[string, (r: Repo) => Repo]>([
  ['a clean tree', (r) => r],
  [
    'edits of every kind',
    (r) =>
      r
        .write('packages/a/file', 'edit\n')
        .rm('packages/b/file')
        .git('mv', 'from', 'to')
        .write('staged', 'staged\n')
        .git('add', 'staged')
        .write('имя', 'edit\n')
        .write('новый', 'untracked\n'),
  ],
])("answers Storybook's change detection on %s", async (name, change) => {
  const names = ['diff', '--name-only', '-z'];
  const { rifty, git } = await session(
    (r) =>
      change(
        r
          .write('from', 'a\nb\nc\n')
          .write('имя', 'name\n')
          .git('add', '.')
          .git('commit', '-qm', 'files'),
      ),
    [
      [...names, '--diff-filter=ad', '--cached'],
      [...names, '--diff-filter=ad'],
      [...names, '--diff-filter=A', '--cached'],
      [...names, '--diff-filter=A'],
      ['ls-files', '--others', '--exclude-standard', '-z'],
      ['rev-parse', '--verify', '--quiet', 'main^{commit}'],
      ['rev-parse', '--verify', '--quiet', 'start^{commit}'],
      ['rev-parse', '--verify', '--quiet', 'missing^{commit}'],
      mb('main', 'HEAD'),
      [...names, '--diff-filter=ad', oid('start^{commit}')],
      [...names, '--diff-filter=A', oid('start^{commit}')],
      ['rev-parse', 'HEAD'],
      ...(name === 'a clean tree' ? [['status', '--porcelain']] : []),
    ],
    '',
    { GIT_OPTIONAL_LOCKS: '0' },
  );
  expect(rifty.said).toEqual(git.said);
});
