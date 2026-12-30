import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { checkOperation, started } from './_git-in-progress.ts';
import { type Repo, pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

const abort = async (repo: Repo, expected: number) => {
  const before = repo.state();
  const real = repo.oracle('merge', '--abort');
  expect(real.status, real.stderr).toBe(expected);
  expect(await repo.rifty('merge', '--abort')).toEqual(real);
  if (expected) expect(repo.state()).toEqual(before);
  checkOperation(repo);
  expect(repo.reread('ls-files', '-s')).toEqual(repo.oracle('ls-files', '-s'));
  expect(repo.state().main).toEqual(before.main);
};

it('refuses without MERGE_HEAD', async () => abort(await pair(), 128));

const cases: [string, (repo: Repo) => void | Promise<void>, number][] = [
  ['unresolved', () => {}, 0],
  ['manual resolution before add', ({ write }) => write('a', 'manual\n'), 0],
  ['local edits after the merge', ({ write }) => write('c', 'newer\n'), 0],
  ['a missing working file', ({ remove }) => remove('c'), 0],
  ['a deleted clean merge', ({ remove }) => remove('b'), 0],
  ['a dirty clean merge', ({ write }) => write('b', 'mine\n'), 128],
  [
    'a staged resolution',
    async ({ write, both }) => {
      write('a', 'resolved\n');
      await both('add', 'a');
    },
    0,
  ],
  [
    'edit after add',
    async ({ write, both }) => {
      write('a', 'resolved\n');
      await both('add', 'a');
      write('a', 'more\n');
    },
    128,
  ],
  [
    'edit after add of our original',
    async ({ write, both }) => {
      write('a', 'ours\n');
      await both('add', 'a');
      write('a', 'later\n');
    },
    0,
  ],
  [
    'an addition staged since the conflict',
    async ({ write, both }) => {
      write('new', 'put back\n');
      await both('add', 'new');
    },
    0,
  ],
  [
    'untracked file where HEAD needs its file back',
    ({ write, oracle, takeOver }) => {
      expect(oracle('rm', '-f', 'b').status).toBe(0);
      write('b', 'private\n');
      takeOver();
    },
    128,
  ],
];

it.each(cases)('abort with %s', async (_, prepare, code) => {
  const repo = await started();
  await prepare(repo);
  await abort(repo, code);
});

it.each(['ours', 'theirs', 'both added', 'binary'])('abort a conflict with %s', async (kind) => {
  const repo = await pair();
  const { oracle, write, takeOver } = repo;
  const run = (...args: string[]) => expect(oracle(...args).status).toBe(0);
  const path = kind === 'both added' ? 'added' : 'a';
  const change = (which: string) => {
    if (kind === which) run('rm', path);
    else write(path, which + (kind === 'binary' ? '\0\n' : '\n'));
    run('add', '-A');
    run('commit', '-m', which);
  };
  run('checkout', '-b', 'side');
  change('theirs');
  run('checkout', 'main');
  change('ours');
  expect(oracle('merge', 'side').status).toBe(1);
  takeOver();
  await abort(repo, 0);
});
