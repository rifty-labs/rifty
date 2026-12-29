import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { checkOperation, started } from './_git-in-progress.ts';
import { pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

for (const verb of ['merge', 'cherry-pick']) {
  for (const resolved of [false, true]) {
    it(`commands during ${verb}, resolved: ${resolved}`, async () => {
      const repo = await started(verb, resolved);
      const { oracle, rifty, state } = repo;
      const before = state();
      for (const args of [
        ['merge', 'main'],
        ['merge', 'side'],
        ['switch', 'same'],
        ['switch', '-c', 'new'],
        ['switch', '--detach', 'main'],
        ['checkout', 'side'],
        ['cherry-pick', 'side'],
        ['commit', '--amend', '-m', 'msg'],
        ['commit', '-m', 'msg', '--', 'a'],
      ]) {
        const real = oracle(...args);
        expect(real.status, args.join(' ')).not.toBe(0);
        expect(await rifty(...args), args.join(' ')).toEqual(real);
        expect(state()).toEqual(before);
        checkOperation(repo);
      }
    });
    if (verb === 'cherry-pick' && resolved) continue;
    it(`pull stops before fetch during ${verb}, resolved: ${resolved}`, async () => {
      const repo = await started(verb, resolved);
      const args = ['pull', '--no-rebase', 'http://localhost:1/missing', 'side'];
      const real = repo.oracle(...args);
      expect(real.status).toBe(128);
      expect(real.stderr).toMatch(/unmerged files|not concluded your merge/);
      expect(await repo.rifty(...args)).toEqual(real);
      checkOperation(repo);
    });
  }
  it.each([
    [true, ['checkout', 'same']],
    [false, ['checkout', '-b', 'new']],
    [false, ['checkout', '-f', 'same']],
  ] as [boolean, string[]][])(
    `ends ${verb} on successful branch checkout (%s, %j)`,
    async (resolved, args) => {
      const repo = await started(verb, resolved);
      const real = repo.oracle(...args);
      expect(real.status).toBe(0);
      expect(await repo.rifty(...args)).toEqual(real);
      checkOperation(repo);
      expect(repo.reread('ls-files', '-s')).toEqual(repo.oracle('ls-files', '-s'));
    },
  );
}

it.each([
  ['MERGE_AUTOSTASH', 'autostash'],
  ['sequencer/todo', 'sequencer'],
  ['MERGE_HEAD', 'octopus'],
])('does not discard unsupported state %s', async (path, feature) => {
  const { write, oracle, state, rifty } = await started('merge', true);
  write(`.git/${path}`, oracle('rev-parse', 'main', 'side').stdout);
  const before = state();
  const result = await rifty('checkout', 'same');
  expect(result.status).toBe(128);
  expect(result.stderr).toContain(`git.checkout.${feature}`);
  expect(state()).toEqual(before);
});

it.each(['revert', 'rebase --merge', 'rebase --apply', 'bisect'])(
  'switch during %s after resolving the index',
  async (verb) => {
    const { write, oracle, takeOver, rifty, state } = await pair();
    const run = (...args: string[]) => expect(oracle(...args).status).toBe(0);
    write('a', 'middle\n');
    run('commit', '-am', 'middle');
    run('checkout', '-b', 'side');
    write('a', 'side\n');
    run('commit', '-am', 'side');
    run('checkout', 'main');
    write('a', 'main\n');
    run('commit', '-am', 'main');
    if (verb === 'bisect') run('bisect', 'start', 'main', 'main~2');
    else {
      const start = verb === 'revert' ? ['revert', 'HEAD~'] : [...verb.split(' '), 'side'];
      expect(oracle(...start).status).toBe(1);
      write('a', 'resolved\n');
      run('add', 'a');
    }
    takeOver();
    const before = state();
    const args = ['switch', verb.startsWith('rebase') ? 'side' : 'main'];
    const real = oracle(...args);
    expect(real.status).toBe(verb === 'bisect' ? 0 : 128);
    expect(await rifty(...args)).toEqual(real);
    if (real.status) expect(state()).toEqual(before);
  },
);

it('distinguishes an am session in rebase-apply', async () => {
  const { write, oracle, rifty } = await pair();
  write('.git/rebase-apply/applying', '');
  const real = oracle('switch', 'main');
  expect(real.status).toBe(128);
  expect(await rifty('switch', 'main')).toEqual(real);
});

// A merge left behind would give the next ordinary commit a second parent.
for (const verb of ['merge', 'cherry-pick']) {
  it.each([
    ['reset', '--hard'],
    ['reset', '--hard', 'HEAD~1'],
    ['reset'],
    ['reset', 'HEAD~1'],
    ['stash', 'push'],
    ['checkout'],
    ['checkout', '-f'],
  ])(`the commit after ${verb} and %s %s %s has one parent`, async (...args: string[]) => {
    const repo = await started(verb, true);
    const { oracle, rifty, reread, write } = repo;
    expect(oracle(...args).status).toBe(0);
    expect(await rifty(...args)).toMatchObject({ status: 0 });
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'AUTO_MERGE'])
      expect(repo.disk.existsSync(`/r/.git/${name}`), name).toBe(false);
    write('note', 'later\n');
    for (const next of [
      ['add', 'note'],
      ['commit', '-m', 'unrelated'],
    ])
      expect((await rifty(...next)).status).toBe(oracle(...next).status);
    const query = ['show', '-s', '--format=%P%n%T%n%B'];
    expect(reread(...query)).toEqual(oracle(...query));
  });
}

it.each([
  ['reset', '--', 'a'],
  ['reset', '--', '.'],
  ['restore', '--staged', '.'],
  ['stash', 'create'],
])('the merge goes on after %s %s %s', async (...args: string[]) => {
  const { oracle, rifty, disk } = await started('merge', true);
  expect(oracle(...args).status).toBe(0);
  expect(oracle('rev-parse', 'MERGE_HEAD').status).toBe(0);
  expect((await rifty(...args)).status).toBe(0);
  expect(disk.existsSync('/r/.git/MERGE_HEAD')).toBe(true);
});

it.each([false, true])('reset --soft during a merge, resolved: %s', async (resolved) => {
  const { oracle, rifty, state } = await started('merge', resolved);
  const before = state();
  const args = ['reset', '--soft', 'HEAD~1'];
  expect(await rifty(...args)).toEqual(oracle(...args));
  expect(state()).toEqual(before);
});

it.each([['checkout', 'same'], ['reset', '--hard'], ['checkout']])(
  'switch works after a revert of the host and %s %s',
  async (...args: string[]) => {
    const { oracle, write, takeOver, rifty } = await pair();
    const run = (...a: string[]) => expect(oracle(...a), a.join(' ')).toMatchObject({ status: 0 });
    run('branch', 'same');
    write('a', 'more\n');
    run('commit', '-am', 'more');
    run('branch', '-f', 'same');
    run('revert', '--no-commit', 'HEAD');
    takeOver();
    expect(await rifty(...args)).toEqual(oracle(...args));
    expect(await rifty('switch', '-c', 'new')).toEqual(oracle('switch', '-c', 'new'));
  },
);

it.each([
  ['commit', '-m', 'step'],
  ['checkout', '-b', 'new'],
  ['checkout', 'HEAD'],
])('%s %s %s works among several reverts of the host', async (...args: string[]) => {
  const { oracle, write, takeOver, rifty, reread } = await pair();
  const run = (...a: string[]) => expect(oracle(...a), a.join(' ')).toMatchObject({ status: 0 });
  for (const word of ['one', 'two', 'three']) {
    write('a', `${word}\n`);
    run('commit', '-am', word);
  }
  expect(oracle('revert', 'HEAD~1', 'HEAD~2').status).toBe(1);
  write('a', 'resolved\n');
  run('add', 'a');
  takeOver();
  expect(oracle(...args).status).toBe(0);
  expect(await rifty(...args)).toMatchObject({ status: 0 });
  expect(reread('show', '-s', '--format=%P%n%T%n%B')).toEqual(
    oracle('show', '-s', '--format=%P%n%T%n%B'),
  );
});

for (const verb of ['cherry-pick', 'revert'])
  it.each([
    [true, ['reset', '--hard']],
    [true, ['checkout', 'HEAD']],
    [false, ['reset', '--hard']],
  ] as [boolean, string[]][])(
    `switch after a row of ${verb} (last step: %s) and %j`,
    async (last, args) => {
      const { oracle, write, takeOver, rifty, disk } = await pair();
      const run = (...a: string[]) =>
        expect(oracle(...a), a.join(' ')).toMatchObject({ status: 0 });
      run('checkout', '-b', 'side');
      write('b', 'fine\n');
      run('commit', '-am', 'fine');
      write('a', 'theirs\n');
      run('commit', '-am', 'conflict');
      write('c', 'tail\n');
      run('commit', '-am', 'tail');
      if (verb === 'cherry-pick') run('checkout', 'main');
      write('a', 'ours\n');
      run('commit', '-am', 'ours');
      const [fine, conflict, tail] = ['side~2', 'side~1', 'side'].map((r) =>
        oracle('rev-parse', verb === 'revert' ? `${r}~1` : r).stdout.trim(),
      ) as [string, string, string];
      const row = last ? [fine, conflict] : [conflict, tail];
      expect(oracle(verb, ...row).status).toBe(1);
      write('a', 'resolved\n');
      run('add', 'a');
      takeOver();
      expect(disk.existsSync('/r/.git/sequencer')).toBe(true);
      expect(oracle(...args).status).toBe(0);
      const mine = await rifty(...args);
      if (args[0] === 'checkout' && verb === 'cherry-pick') {
        expect(mine.stderr).toContain('git.checkout.sequencer');
        return;
      }
      expect(mine.status).toBe(0);
      const real = oracle('switch', '-c', 'new');
      expect(real.status).toBe(last ? 0 : 128);
      expect((await rifty('switch', '-c', 'new')).status).toBe(real.status);
      expect(disk.existsSync('/r/.git/sequencer')).toBe(!last);
    },
  );
