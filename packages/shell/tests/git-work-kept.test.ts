/** `git merge` and `git cherry-pick` over uncommitted work, beside the host's git. */
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

it.each(['merge', 'cherry-pick'])('a conflict stops %s before it starts', async (verb) => {
  const { both, write, remove, rifty, state } = await pair();
  await both('checkout', '-b', 'side');
  write('a', 'theirs\n');
  write('b', 'theirs\n');
  remove('c');
  write('n', 'theirs alone\n');
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  write('a', 'ours\n');
  write('c', 'ours\n');
  await both('commit', '-a', '-m', 'main');
  const before = state();
  expect(await rifty(verb, 'side')).toEqual({
    status: 128,
    stdout: '',
    stderr: `fatal: Not implemented: git.${verb}.conflict (the ${verb} was not started and your files are as they were: rifty cannot stop at a conflict. Conflicts: a, c)\n`,
  });
  expect(state()).toEqual(before);
});

it('a merge of what is already there leaves files and index alone', async () => {
  const { both, write, state } = await pair();
  await both('checkout', '-b', 'topic');
  write('a', 'staged\n');
  write('n', 'new\n');
  await both('add', '.');
  write('b', 'local\n');
  const before = state();
  await both('merge', 'main');
  expect(state()).toEqual(before);
});

type Repo = Awaited<ReturnType<typeof pair>>;

const WORK: Record<string, (repo: Repo) => Promise<void> | void> = {
  none: () => {},
  'another file edited': (r) => r.write('b', 'mine\n'),
  'another file staged': async (r) => {
    r.write('b', 'mine\n');
    await r.both('add', 'b');
  },
  'a new file staged': async (r) => {
    r.write('n', 'mine\n');
    await r.both('add', 'n');
  },
  'an untracked file aside': (r) => r.write('d/n', 'mine\n'),
  'another file deleted': (r) => r.remove('b'),
  'the same file edited': (r) => r.write('a', 'mine\n'),
  'the same file staged': async (r) => {
    r.write('a', 'mine\n');
    await r.both('add', 'a');
  },
  'the same file and another, staged and edited on': async (r) => {
    r.write('a', 'mine\n');
    r.write('b', 'mine\n');
    await r.both('add', '.');
    r.write('a', 'mine, later\n');
  },
  'a file edited that goes away': (r) => r.write('d/e', 'mine\n'),
  'an untracked file in the place of a new one': (r) => r.write('s', 'mine\n'),
  'untracked and edited files in the way': (r) => {
    r.write('s', 'mine\n');
    r.write('a', 'mine\n');
    r.write('d/e', 'mine\n');
  },
  'an untracked file in the place of a new directory': (r) => r.write('t', 'mine\n'),
  'a directory with an untracked file in the place of a new file': (r) => r.write('s/x', 'mine\n'),
};

it.each(
  Object.keys(WORK).flatMap((work) =>
    [
      ['merge', 'a fast-forward'],
      ['merge', 'a merge commit'],
      ['cherry-pick', 'a pick'],
    ].map(([verb, kind]) => [work, verb as string, kind as string] as const),
  ),
)('%s: git %s, %s', async (work, verb, kind) => {
  const repo = await pair();
  const { both, write, remove, rifty, oracle, files, hostFiles, state } = repo;
  await both('checkout', '-b', 'side');
  write('a', 'theirs\n');
  write('s', 'theirs\n');
  write('t/f', 'theirs\n');
  remove('d/e');
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  if (kind !== 'a fast-forward') {
    write('c', 'ours\n');
    await both('commit', '-a', '-m', 'main');
  }
  await WORK[work]?.(repo);
  const before = state();
  const real = oracle(verb, 'side');
  const mine = await rifty(verb, 'side');
  expect({ ...mine, stdout: '' }).toEqual({ ...real, stdout: '' });
  expect(files()).toEqual(hostFiles());
  const lines = (status: { stdout: string }) => status.stdout.split('\n').sort();
  expect(lines(await rifty('status', '--porcelain'))).toEqual(
    lines(oracle('status', '--porcelain', '-uall')),
  );
  if (real.status !== 0) expect(state()).toEqual(before);
});
