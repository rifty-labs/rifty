import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { checkOperation, started } from './_git-in-progress.ts';
import { pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

it.each([
  ['commit', '-m', 'resolved'],
  ['commit'],
  ['commit', '--no-edit'],
  ['merge', '--continue'],
  ['commit', '-am', 'all'],
  ['commit', '-i', '-m', 'included', 'a'],
])('finish an imported merge with %s %s', async (...args: string[]) => {
  const repo = await started();
  const { write, both, oracle, rifty, reread } = repo;
  write('a', 'merged\n');
  if (!args.includes('-am') && !args.includes('-i')) await both('add', 'a');
  const real = oracle('-c', 'core.editor=true', ...args);
  expect(real.status, real.stderr).toBe(0);
  const mine = await rifty(...args);
  expect(mine.status, mine.stderr).toBe(0);
  expect(mine.stderr).toBe(real.stderr);
  const label = (s: string) => s.replace(/\b[0-9a-f]{7}\]/, 'oid]');
  expect(label(mine.stdout)).toBe(label(real.stdout));
  checkOperation(repo);
  for (const query of [
    ['show', '-s', '--format=%P%n%T%n%B'],
    ['ls-files', '-s'],
  ])
    expect(reread(...query)).toEqual(oracle(...query));
});

it.each([['commit'], ['commit', '-m', 'no'], ['merge', '--continue']])(
  'refuses %j while unmerged',
  async (...args: string[]) => {
    const repo = await started();
    const before = repo.state();
    const real = repo.oracle(...args);
    expect(real.status).toBe(128);
    expect(await repo.rifty(...args)).toEqual(real);
    expect(repo.state()).toEqual(before);
    checkOperation(repo);
  },
);

it('keeps both parents even when all resolutions take our tree', async () => {
  const repo = await started();
  const { oracle, takeOver, rifty, reread } = repo;
  expect(oracle('restore', '--source=HEAD', '--staged', '--worktree', 'a', 'b').status).toBe(0);
  takeOver();
  expect(oracle('commit', '-m', 'ours').status).toBe(0);
  expect(await rifty('commit', '-m', 'ours')).toMatchObject({ status: 0 });
  expect(reread('show', '-s', '--format=%P%n%T')).toEqual(oracle('show', '-s', '--format=%P%n%T'));
  checkOperation(repo);
});

it('cannot continue an absent merge', async () => {
  const { oracle, rifty } = await pair();
  expect(await rifty('merge', '--continue')).toEqual(oracle('merge', '--continue'));
});

it('does not follow a MERGE_MSG symlink', async () => {
  const { remove, link, rifty, state } = await started('merge', true);
  remove('.git/MERGE_MSG');
  link('../untracked', '.git/MERGE_MSG');
  const before = state();
  const result = await rifty('merge', '--continue');
  expect(result.status).toBe(128);
  expect(result.stderr).toContain('git.commit.message-symlink');
  expect(state()).toEqual(before);
});

it('a missing parent is not a one-parent commit', async () => {
  const { write, state, rifty } = await started('merge', true);
  write('.git/MERGE_HEAD', `${'e'.repeat(40)}\n`);
  const before = state();
  const result = await rifty('commit', '-m', 'bad');
  expect(result.status).toBe(128);
  expect(result.stderr).toContain('MERGE_HEAD');
  expect(state()).toEqual(before);
});

it.each(['commit', 'merge --continue'])(
  'passes the merge message through hooks on %s',
  async (command) => {
    const repo = await started('merge', true);
    const { write, chmod, oracle, reread, env } = repo;
    write(
      '.git/hooks/prepare-commit-msg',
      '#!/bin/sh\necho "$2" > source\necho prepared >> "$1"\n',
    );
    chmod('.git/hooks/prepare-commit-msg', 0o755);
    const real = oracle('-c', 'core.editor=true', ...command.split(' '));
    expect(real.status).toBe(0);
    const result = await new Shell({ cwd: '/r', env }).run(`git ${command}`);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(reread('show', '-s', '--format=%P%n%B')).toEqual(
      oracle('show', '-s', '--format=%P%n%B'),
    );
    checkOperation(repo);
  },
);

it('rejecting the message keeps the merge open and the resolution staged', async () => {
  const repo = await started('merge', true);
  repo.write('.git/hooks/commit-msg', '#!/bin/sh\nexit 1\n');
  repo.chmod('.git/hooks/commit-msg', 0o755);
  const before = repo.state();
  const out = await new Shell({ cwd: '/r', env: repo.env }).run('git merge --continue');
  expect(out.exitCode, out.stderr).toBe(1);
  expect(repo.state().index).toEqual(before.index);
  expect(repo.state().main).toEqual(before.main);
  checkOperation(repo);
});

it('a hook ending the merge stops publication even on the same HEAD', async () => {
  const repo = await started('merge', true);
  repo.write('.git/hooks/commit-msg', '#!/bin/sh\ngit checkout main\n');
  repo.chmod('.git/hooks/commit-msg', 0o755);
  const before = repo.state();
  const out = await new Shell({ cwd: '/r', env: repo.env }).run('git merge --continue');
  expect(out.exitCode).toBe(128);
  expect(out.stderr).toContain('git.commit.operation-changed');
  expect(repo.state().main).toEqual(before.main);
});

it.each([
  ['core.commentChar', ';'],
  ['core.commentString', '//'],
])('git commit -a takes markers and removes only %s comments', async (key, prefix) => {
  const repo = await started();
  const { oracle, write, takeOver, rifty, reread } = repo;
  expect(oracle('config', key, prefix).status).toBe(0);
  write('.git/MERGE_MSG', `#12 fix\n\n${prefix} Conflicts:\n${prefix}\ta\n`);
  takeOver();
  expect(oracle('-c', 'core.editor=true', 'commit', '-a').status).toBe(0);
  expect((await rifty('commit', '-a')).status).toBe(0);
  const query = ['show', '-s', '--format=%P%n%T%n%B'];
  expect(reread(...query)).toEqual(oracle(...query));
  expect(reread('show', 'HEAD:a').stdout).toContain('<<<<<<< HEAD');
  checkOperation(repo);
});

it.each(['scissors', 'whitespace'])(
  'refuses an editor template with cleanup=%s',
  async (cleanup) => {
    const { both, rifty, state } = await started('merge', true);
    await both('config', 'commit.cleanup', cleanup);
    const before = state();
    const result = await rifty('merge', '--continue');
    expect(result.status).toBe(128);
    expect(result.stderr).toContain('git.commit.cleanup');
    expect(state()).toEqual(before);
  },
);

it.each([
  ['add', 'ours'],
  ['add', '.'],
  ['add', '-A'],
  ['add', '-u'],
])('%s %s takes our name of a file both sides renamed', async (...args: string[]) => {
  const repo = await pair();
  const { oracle, takeOver, rifty, reread } = repo;
  const run = (...a: string[]) => expect(oracle(...a), a.join(' ')).toMatchObject({ status: 0 });
  run('checkout', '-b', 'side');
  run('mv', 'a', 'theirs');
  run('commit', '-m', 'side');
  run('checkout', 'main');
  run('mv', 'a', 'ours');
  run('commit', '-m', 'ours');
  expect(oracle('merge', 'side').status).toBe(1);
  run('rm', 'a', 'theirs');
  takeOver();
  for (const step of [args, ['commit', '-m', 'merged']]) {
    const real = oracle(...step);
    expect(real.status, real.stderr).toBe(0);
    expect(await rifty(...step)).toMatchObject({ status: 0 });
  }
  const query = ['show', '-s', '--format=%P%n%T'];
  expect(reread(...query)).toEqual(oracle(...query));
  checkOperation(repo);
});
