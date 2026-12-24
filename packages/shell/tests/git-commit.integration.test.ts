/** `git commit` beside the host's git: the same lines, the same commits, index and files. */
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, base, load, session } from './_host-git.ts';

beforeAll(() => {
  const repo = new Repo(base);
  repo.mkdir('.').git('init', '-q', '-b', 'main');
  repo.write('a', '1\n').write('b', '1\n').write('d/c', '1\n').write('t', '1\n2\n3\n4\n5\n');
  repo.git('add', '.').git('commit', '-qm', 'one');
  repo.write('a', '2\n').git('commit', '-qam', 'two');
});

/** Of the status git prints in place of a commit rifty prints the last line. */
async function both(...given: Parameters<typeof session>) {
  const pair = await session(...given);
  for (const said of pair.git.said as { out: string }[])
    said.out = said.out.replace(
      /^(?:On branch|HEAD detached)[\s\S]*\n(?=(?:no|nothing) .*\n$|No changes\n$)/,
      '',
    );
  return pair;
}

const c = (...args: string[]): string[] => ['commit', ...args];
const x = (...args: string[]): string[] => ['commit', '-m', 'x', ...args];
const edits = (r: Repo): Repo => r.write('a', '3\n').write('b', '3\n').git('add', 'b');

const ROWS: Record<string, [setup: (r: Repo) => unknown, lines: string[][], cwd?: string]> = {
  'what is staged': [(r) => edits(r).write('new', '1\n').git('add', 'new'), [x()]],
  'the counts of a changed file': [
    (r) => r.write('t', '0\n1\n3\n3\n5\n6'),
    [x('-a'), x('--allow-empty')],
  ],
  'a deleted, a binary, an empty and an executable file': [
    (r) => {
      r.rm('t').write('bin', 'a\0b').write('none', '').write('run', '1\n').link('a', 'link');
      r.chmod('run', 0o755).git('add', '-A');
    },
    [x()],
  ],
  'a mode alone, staged': [(r) => r.chmod('a', 0o755).git('add', 'a'), [x()]],
  'a tracked file the ignore rules name': [
    (r) => r.write('.gitignore', 'a\nd\n').write('a', '3\n').write('d/c', '3\n'),
    [x('d'), x('-a')],
  ],
  'a submodule at another commit': [
    (r) =>
      r
        .git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`)
        .mkdir('sub')
        .git('commit', '-qm', 'sub')
        .git('update-index', '--cacheinfo', `160000,${'2'.repeat(40)},sub`),
    [x(), ['log', '-n', '1', '--format=%H']],
  ],
  'files with a conflict': [
    (r) =>
      r
        .write('a', 's\n')
        .git('stash', '-q')
        .write('a', '3\n')
        .git('commit', '-qam', 'three')
        .fails('stash', 'pop', '-q'),
    [x(), c('--allow-empty', '-m', 'x'), x('-a')],
  ],
  'names that need quotes': [
    (r) => r.write('é "q"', '1\n').write('s p', '').git('add', '.'),
    [x()],
  ],
  '-q, --quiet and a refusal': [
    (r) => edits(r),
    [x('-q'), x('-a', '--quiet'), x('-q'), x('--quiet', '--no-quiet', '--allow-empty')],
  ],
  'one path; the staged rest stays staged': [
    (r) => edits(r).write('new', '1\n').git('add', 'new'),
    [x('a'), ['status', '-s'], x('--', 'b')],
  ],
  'a staged path with a later edit': [(r) => edits(r).write('b', '4\n'), [x('b')]],
  'a new staged path': [(r) => r.write('n/m', '1\n').git('add', 'n/m').write('o', ''), [x('n')]],
  'a directory with a deleted and an untracked file in it': [
    (r) => r.write('d/n', '1\n').rm('d/c').write('b', '2\n').git('add', 'b'),
    [x('d')],
  ],
  'a path beside others of its directory': [
    (r) =>
      r
        .write('d/e/f', '1\n')
        .write('d/g', '1\n')
        .git('add', '.')
        .git('commit', '-qm', 'more')
        .write('d/c', '2\n')
        .write('d/g', '2\n')
        .git('add', 'd/g'),
    [x('d/c')],
  ],
  'nothing new in the path, a new directory staged': [
    (r) => r.write('n/m', '1\n').write('gone', '').git('add', '.').rm('gone'),
    [x('a')],
  ],
  'a path taken out of the index': [
    (r) => r.git('rm', '-q', '--cached', 'b'),
    [x('b'), ['status', '-s']],
  ],
  'a path removed': [(r) => r.git('rm', '-q', 'b').write('a', '3\n').git('add', 'a'), [x('b')]],
  'a file where a directory was, by path': [
    (r) => r.rm('d').write('d', 'file\n').git('add', '-A'),
    [x('d')],
  ],
  'a path with nothing new, other changes staged': [
    (r) => edits(r).git('checkout', '-q', 'a').write('new', '1\n').git('add', 'new'),
    [x('a'), ['status', '-s'], x('a', '--allow-empty')],
  ],
  'paths git does not know': [
    (r) => edits(r).write('new', '1\n'),
    [x('nope', 'a', 'new'), x('-i', 'nope'), x('')],
  ],
  '-i takes the staged rest too, -o only the path': [
    (r) => edits(r).write('d/c', '2\n'),
    [x('-o', 'd'), x('-i', 'a')],
  ],
  'from a directory below': [
    (r) => r.write('b', '2\n').write('d/c', '2\n'),
    [x(), x('../nope'), x('c'), x('.'), x('../b')],
    'd',
  ],
  'options that contradict': [
    (r) => edits(r),
    [x('-a', 'a'), x('-io', 'a'), x('-ai'), x('-i'), x('-o'), x('-F', 'a')],
  ],
  'nothing to commit': [(r) => r, [x(), x('-a'), x('a'), c('-m', '')]],
  'nothing to commit beside an untracked file': [(r) => r.write('new', ''), [x(), x('-a')]],
  '-a that undoes what is staged leaves it staged': [
    (r) => r.write('b', '3\n').git('add', 'b').write('b', '1\n'),
    [x('-a'), ['status', '-s']],
  ],
  'an empty message stages nothing': [
    (r) => edits(r),
    [c('-am', ''), c('-a', '-m', ' \n '), ['status', '-s'], c('--allow-empty', '--no-edit')],
  ],
  'the message is tidied': [
    (r) => r,
    [c('--allow-empty', '-m', '\n  lead  \nsame \n\n \n\nb\t\n', '-m', '', '-m', '# c')],
  ],
  'the message from a file': [
    (r) => r.write('m', '\nsub\nject\n\nbody\n\n').write('e', '\n'),
    [
      c('--allow-empty', '-F', 'm'),
      c('--allow-empty', '--file=../nope'),
      c('--allow-empty', '-F', 'd'),
      c('--allow-empty', '-F', 'e'),
    ],
  ],
  '--amend keeps the author': [
    (r) => r.git('commit', '-q', '--amend', '--no-edit', '--author=O <o@x>').write('b', '2\n'),
    [
      c('--amend', '--no-edit'),
      c('--amend', '-am', 'new'),
      c('--amend', '-m', 'who', '--author', 'P Q <p@q>'),
    ],
  ],
  '--amend with a path': [
    (r) => r.write('b', '2\n').write('d/c', '3\n').git('add', 'd/c'),
    [c('--amend', '-m', 'x', 'b'), c('--amend', '-o', '-m', 'y'), ['status', '-s']],
  ],
  '--amend that leaves nothing': [
    (r) => r.write('a', '1\n').write('b', '2\n').write('new', ''),
    [
      c('--amend', '-m', 'x', 'a'),
      c('--amend', '-m', 'x', 'a', '--allow-empty'),
      c('--amend', '-m', 'y'),
      ['status', '-s'],
    ],
  ],
  '--amend of the first commit': [
    (r) => r.git('checkout', '-q', '--orphan', 'z').git('commit', '-qm', 'r'),
    [c('--amend', '-m', 'r2')],
  ],
  '--amend of a merge': [
    (r) =>
      r
        .git('checkout', '-qb', 's', 'HEAD~')
        .write('s', '1\n')
        .git('add', 's')
        .git('commit', '-qm', 's')
        .git('merge', '-qm', 'mm', 'main'),
    [c('--amend', '-m', 'mmm')],
  ],
  '--amend of a merge that took nothing': [
    (r) =>
      r
        .git('checkout', '-qb', 's', 'HEAD~')
        .git('commit', '-q', '--allow-empty', '-m', 's')
        .git('merge', '-q', '-s', 'ours', '-m', 'mm', 'main'),
    [c('--amend', '-m', 'mmm')],
  ],
  '--amend with no commit': [
    (r) => r.git('checkout', '-q', '--orphan', 'z'),
    [c('--amend', '-m', 'r')],
  ],
  'the first commit': [
    (r) => r.git('checkout', '-q', '--orphan', 'f/z').write('new', '1\n'),
    [x('b', 'd'), x()],
  ],
  'the first commit of nothing': [
    (r) => r.git('checkout', '-q', '--orphan', 'z').git('rm', '-rfq', '.'),
    [x(), x('--allow-empty')],
  ],
  'a detached HEAD': [(r) => edits(r).git('checkout', '-q', '--detach'), [x()]],
  '--author': [
    (r) => r,
    [
      x('--allow-empty', '--author', 'A  B <a@b>'),
      x('--allow-empty', '--author=T <t@example.com>'),
    ],
  ],
  'the last of an option and its opposite counts': [
    (r) => edits(r),
    [
      c('--amend', '--no-amend', '-m', 'w', '--no-message', '-m', 'x', '-a', '--no-all'),
      x('--allow-empty', '--no-allow-empty'),
    ],
  ],
  'options git does not have': [
    (r) => edits(r),
    [x('--nope'), x('-Z'), c('-m'), x('--allow'), x('--quiet=1'), c('--message')],
  ],
};

/** The forms of `git help commit`, DATE FORMATS, their edges, and what git refuses. */
const DATES = [
  ['1700000000', '1700000000 +0130', '1700000000 -0000', '100000000 -08', ' 1700000000 +02:00 '],
  ['@1700000000 -0800', '@5 +0100', '@5', '99999999 +0000', '4102444799 +0000', '4102444800 +0000'],
  ['2020-01-02T03:04:05Z', '2020-01-02 03:04:05', '2020-01-02T03:04', '2020-1-2 3:4:5 UTC'],
  ['2020-01-02 03:04:05 +0200', '2020-01-02T03:04:05.123-03:30', '2020-02-30 24:04:60 +1500'],
  [
    '2020.01.02 03:04:05',
    '01/02/2020 03:04:05 +0200',
    '02.01.2020 03:04:05',
    '2020/01/02 03:04:05',
  ],
  ['Thu, 07 Apr 2005 22:13:13 +0200', '7 apr 2005 22:13 GMT', 'Thu Apr 7 22:13:13 2005 -0200'],
  ['2020-01-02', 'soon', '1969-12-31 23:59:59 +0000', '2100-01-01 00:00:00 +0000'],
];

describe('git commit beside git', () => {
  for (const [name, [setup, lines, cwd]] of Object.entries(ROWS)) {
    it(name, async () => {
      const { git, rifty } = await both(setup, lines, cwd);
      expect(rifty).toEqual(git);
    });
  }

  it.each(DATES)('dates in the environment: %s', async (...dates) => {
    for (const date of dates) {
      const env = { TZ: 'UTC', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
      const { git, rifty } = await both((r) => edits(r), [x(), ['tag', '-m', 'y', 'v']], '', env);
      expect(rifty, date).toEqual(git);
    }
  });
});

it('the committer has a date of its own, and a tag is made then', async () => {
  const env = { GIT_AUTHOR_DATE: '1700000000 +0130', GIT_COMMITTER_DATE: '1700000600 -0800' };
  const { git, rifty } = await both((r) => edits(r), [x(), ['tag', '-m', 'y', 'v']], '', env);
  expect(rifty).toEqual(git);
});

it('without names in the environment the ones of the configuration count, each for its part', async () => {
  const NONE = { GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined };
  const env = { ...NONE, GIT_COMMITTER_NAME: undefined, GIT_COMMITTER_EMAIL: undefined };
  const setup = (r: Repo) =>
    edits(r)
      .git('config', 'user.name', 'U')
      .git('config', 'user.email', 'u@x')
      .git('config', 'committer.name', 'C')
      .git('config', 'author.email', 'a@x');
  const lines = [x(), ['tag', '-m', 'y', 'v']];
  for (const given of [env, { ...env, GIT_AUTHOR_NAME: 'Env' }]) {
    const { git, rifty } = await both(setup, lines, '', given);
    expect(rifty).toEqual(git);
  }
});

it('a date rifty cannot read stops what would write it, and changes nothing', async () => {
  const env = { GIT_AUTHOR_DATE: 'soon', GIT_COMMITTER_DATE: 'soon' };
  const setup = (r: Repo) =>
    r.git('checkout', '-qb', 's', 'HEAD~').write('s', '').git('add', 's').git('commit', '-qm', 's');
  for (const line of [
    ['merge', 'main'],
    ['cherry-pick', 'main'],
    ['revert', 'HEAD'],
  ]) {
    const before = await both(setup, [['status', '--porcelain']]);
    const { said, ...after } = (await both(setup, [line], '', env)).rifty;
    expect(said).toMatchObject([
      { code: 128, err: expect.stringContaining('invalid date format: soon') },
    ]);
    expect({ said: before.rifty.said, ...after }).toEqual(before.rifty);
  }
});

it('a date git would read by guessing is refused', async () => {
  for (const date of [
    '2020-13-02 03:04:05',
    '2020-00-02 03:04:05',
    '2020-01-32 03:04:05',
    '2020-01-00 03:04:05',
    '2020-01-02 03:60:05',
    '1600000000 +2400',
    '1600000000 +0060',
  ]) {
    const env = { GIT_AUTHOR_DATE: date };
    const { rifty } = await both((r) => edits(r), [x()], '', env);
    expect(rifty.said, date).toMatchObject([
      { code: 128, err: `fatal: invalid date format: ${date}\n` },
    ]);
  }
});

it.each(['merge', 'cherry-pick', 'revert'])(
  'the committer of a %s has a date of its own',
  async (verb) => {
    const env = { GIT_AUTHOR_DATE: '1700000000 +0130', GIT_COMMITTER_DATE: '1700000600 -0800' };
    const setup = (r: Repo) =>
      r
        .git('checkout', '-qb', 's', 'HEAD~')
        .write('s', '')
        .git('add', 's')
        .git('commit', '-qm', 's');
    const line =
      {
        merge: ['merge', 'main'],
        'cherry-pick': ['cherry-pick', 'main'],
        revert: ['revert', 'HEAD'],
      }[verb] ?? [];
    const { git, rifty } = await both(setup, [line], '', env);
    expect(rifty.said).toMatchObject([{ code: 0 }]);
    expect(rifty.refs).toBe(git.refs);
  },
);

it('the message from a pipe', async () => {
  installMemoryFs();
  load(base, '/r');
  const run = await new Shell({ cwd: '/r', env: ENV }).run(
    "printf 'from\\na pipe\\n\\nbody' | git commit --allow-empty -F -",
  );
  expect(run.stdout).toMatch(/^\[main \w{7}\] from a pipe\n$/);
});

it.each(['merge', 'cherry-pick'])(
  'a commit that ends a %s is refused, and nothing is staged',
  async (verb) => {
    const { rifty } = await both(
      (r) => {
        r.git('checkout', '-qb', 's', 'HEAD~').write('a', 's\n').git('commit', '-qam', 's');
        r.fails(verb, 'main').write('a', 'both\n').git('add', 'a').write('b', '2\n');
      },
      [x('-a'), x()],
    );
    const err = expect.stringMatching(/git\.commit\.(MERGE|CHERRY_PICK)_HEAD/);
    expect(rifty.said).toMatchObject([
      { code: 128, out: '', err },
      { code: 128, err },
    ]);
    expect(rifty.status).toBe('M  a\n M b\n');
  },
);

it('what git has and rifty lacks is refused by name, and nothing is staged', async () => {
  const { rifty } = await both(
    (r) => edits(r),
    [
      x('-a', '-s'),
      x('-a', '--date', '2020-01-01'),
      x('--fixup', 'HEAD'),
      x('*'),
      x('--author', 'someone', '-a'),
      x('-a', '--dry-run'),
      x('-an'),
      ['status', '-s'],
    ],
  );
  const refused = (what: string) => ({ code: 128, out: '', err: expect.stringContaining(what) });
  expect(rifty.said).toMatchObject([
    refused('git.commit.signoff'),
    refused('git.commit.date'),
    refused('git.commit.fixup'),
    refused('git.commit.pathspec'),
    refused('git.commit.author'),
    refused('git.commit.dry-run'),
    refused('git.commit.no-verify'),
    { out: ' M a\nM  b\n' },
  ]);
});
