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
