/** `git commit` beside the host's git: the same lines, the same commits, index and files. */
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { VfsError, installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, base, load, native, root, save, session, state } from './_host-git.ts';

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
  'a name past ASCII, core.quotePath off': [
    (r) => r.git('config', 'core.quotePath', 'off').write('é', '1\n').git('add', '.'),
    [x()],
  ],
  'core.quotePath as a hexadecimal number': [
    (r) => r.git('config', 'core.quotePath', '0x1').write('é', '1\n').git('add', '.'),
    [x()],
  ],
  'a core.quotePath git cannot read': [
    (r) => r.write('é', '1\n').git('add', '.').git('config', 'core.quotePath', 'wat'),
    [x()],
  ],
  'a mode alone, staged': [(r) => r.chmod('a', 0o755).git('add', 'a'), [x()]],
  'a mode alone, not staged': [
    (r) => edits(r).chmod('a', 0o755).chmod('t', 0o755),
    [x('t'), x('-a')],
  ],
  'a mode where the configuration says it does not count': [
    (r) => r.git('config', 'core.fileMode', 'false').write('a', '3\n').chmod('a', 0o755),
    [x('-a')],
  ],
  'a link in place of a file with the same bytes': [
    (r) => r.write('l', 'a').git('add', 'l').git('commit', '-qm', 'l').rm('l').link('a', 'l'),
    [x('-a')],
  ],
  'a file said to be unchanged': [
    (r) => edits(r).git('update-index', '--assume-unchanged', 'a').write('t', '1\n'),
    [x('-i', 'a'), x('-a'), x('a')],
  ],
  'nothing but a change git was told not to look at': [
    (r) => r.git('update-index', '--assume-unchanged', 'a').write('a', '3\n'),
    [x('-a'), x('-i', 'a')],
  ],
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
  ...Object.fromEntries(
    [['a'], ['-i', 'a'], ['-a']].map((take) => [
      `a file with a conflict, taken by ${take.join(' ')}`,
      [
        (r: Repo) =>
          r
            .write('a', 's\n')
            .git('stash', '-q')
            .write('a', '3\n')
            .git('commit', '-qam', 'three')
            .fails('stash', 'pop', '-q')
            .write('b', '2\n'),
        [x(...take)],
      ] as const,
    ]),
  ),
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
  'a path that says it is a directory': [
    (r) => edits(r).write('d/c', '2\n'),
    [x('a/'), x('a/.'), x('-i', 'a/'), x('d/')],
  ],
  'a path removed': [(r) => r.git('rm', '-q', 'b').write('a', '3\n').git('add', 'a'), [x('b')]],
  'a file where a directory was, by path': [
    (r) => r.rm('d').write('d', 'file\n').git('add', '-A'),
    [x('d')],
  ],
  'a file whose place a directory has taken': [
    (r) => edits(r).rm('a').write('a/q', '1\n'),
    [x('a'), x('.'), x('-i', 'a')],
  ],
  'files behind a link that took the place of their directory': [
    (r) => {
      r.write('d/k', '1\n').git('add', '.').git('commit', '-qm', 'k').rm('d');
      edits(r).write('z/c', 'z\n').link('z', 'd');
    },
    [x('d')],
  ],
  'the same, the link staged': [
    (r) => edits(r).rm('d').write('z/c', 'z\n').link('z', 'd').git('add', '-A').write('b', '4\n'),
    [x('d'), ['status', '-s']],
  ],
  'the same, the files out of the index': [
    (r) => edits(r).git('rm', '-qr', '--cached', 'd').rm('d').write('z/c', 'z\n').link('z', 'd'),
    [x('d')],
  ],
  'the same, all at once': [
    (r) => edits(r).rm('d').write('z/c', 'z\n').link('z', 'd'),
    [x('-i', 'd')],
  ],
  'a file named behind such a link, staged and not': [
    (r) => edits(r).rm('d').write('z/c', 'z\n').link('z', 'd').git('add', 'd'),
    [x('d/c'), x('.')],
  ],
  'all files, one of them behind such a link': [
    (r) => edits(r).rm('d').write('z/c', 'z\n').link('z', 'd').git('add', 'd'),
    [x('.')],
  ],
  'a link staged in a directory that is named': [
    (r) => {
      r.write('d/e/f', '1\n').git('add', '.').git('commit', '-qm', 'f').rm('d/e');
      r.write('z/f', 'z\n').link('../z', 'd/e').git('add', 'd');
    },
    [x('d')],
  ],
  'a file staged in place of a directory that is back': [
    (r) => edits(r).rm('d').write('d', '1\n').git('add', 'd').rm('d').write('d/c', 'n\n'),
    [x('d/c'), ['status', '-s'], x()],
  ],
  'a file staged in place of a directory, one of its files committed': [
    (r) => {
      r.write('d/k', '1\n').git('add', '.').git('commit', '-qm', 'k').rm('d');
      r.write('d', '1\n').git('add', 'd').rm('d').write('d/c', 'n\n').write('d/k', 'n\n');
    },
    [x('d/c'), ['status', '-s']],
  ],
  'an author without its closing bracket is no author': [
    (r) => edits(r),
    [x('--author', 'A <a@b> c'), x('-a', '--author', '<>')],
  ],
  'a message of sign-offs alone is empty': [
    (r) => edits(r).write('m', 'Signed-off-by: A <a@b>\n\nSigned-off-by: B\n'),
    [
      c('-a', '-m', 'Signed-off-by: A <a@b>'),
      c('-a', '-m', 'Signed-off-by: A\u2028B\rC'),
      c('-aF', 'm'),
      c('--amend', '-m', 'Signed-off-by: A <a@b>'),
      c('--allow-empty', '-m', 'Signed-off-by:'),
      c('--allow-empty', '-m', 'signed-off-by: A'),
      c('-am', 'Signed-off-by: A\nx'),
    ],
  ],
  'an author with a no-break space at the end': [
    (r) => edits(r),
    [x('--author', 'A\u00a0<a@b>'), x('-a', '--author', ' \t A \t <a@b>')],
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
    [
      c('--allow-empty', '-m', '\n  lead  \nsame \n\n \n\nb\t\n', '-m', '', '-m', '# c'),
      c('--allow-empty', '-m', '\t\f\n\v\n a \n'),
    ],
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
  '--amend tidies a message kept': [
    (r) => {
      const odd = '\n\n  a \r\n\n\n\nb  \n# c\n\n';
      r.git('commit', '-q', '--amend', '--cleanup=verbatim', '-m', odd);
    },
    [c('--amend', '--no-edit')],
  ],
  '--amend keeps no empty message': [
    (r) => r.git('commit', '-q', '--amend', '--allow-empty-message', '-m', '').write('b', '2\n'),
    [c('--amend', '-a', '--no-edit'), ['status', '-s']],
  ],
  '--amend where the parents were not fetched': [
    (r) =>
      r
        .git('clone', '-q', '--depth', '1', `file://${r.dir}`, '.git/shallow-copy')
        .move('.git/shallow-copy/.git', '.git-shallow')
        .rm('.git')
        .move('.git-shallow', '.git')
        .write('b', '2\n'),
    [c('--amend', '-m', 'y', 'b'), ['log', '--format=%H'], x('--allow-empty')],
  ],
  '--amend with no commit': [
    (r) => r.git('checkout', '-q', '--orphan', 'z'),
    [c('--amend', '-m', 'r')],
  ],
  'the first commit': [
    (r) => r.git('checkout', '-q', '--orphan', 'f/z').write('new', '1\n'),
    [x('b', 'd'), x()],
  ],
  '-o without a path takes nothing': [
    (r) => edits(r),
    [x('-o', '--allow-empty'), ['status', '-s']],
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
      x('--allow-empty', '--author', ' "Q, R."; <\'q@r\' > and more'),
      x('--allow-empty', '--author', 'A\nB <a <b@c>'),
      x('--allow-empty', '--author', 'no address <>'),
      x('--allow-empty', '--author', '<a@b>'),
      c('--amend', '-m', 'y', '--author', ', <a@b>'),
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
  'one dash too few': [
    (r) => edits(r),
    [c('-amend'), x('-all'), x('-no-edit'), x('-sign'), c('-message', '-am')],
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
  [
    '2020-01-02',
    'soon',
    '1969-12-31 23:59:59 +0000',
    '1969-12-31 23:59:59 -0100',
    '2100-01-01 00:00:00 +0000',
  ],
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

it.each([
  [{ GIT_AUTHOR_NAME: ' A <x>, ', GIT_COMMITTER_NAME: '"Q"\n', GIT_COMMITTER_EMAIL: '<q@r>' }],
  [{ GIT_AUTHOR_NAME: '' }],
  [{ GIT_COMMITTER_NAME: '' }],
  [{ GIT_COMMITTER_NAME: ' <> ' }],
  [{ GIT_AUTHOR_EMAIL: '', GIT_COMMITTER_EMAIL: '' }],
])('names git tidies or refuses: %j', async (env) => {
  const lines = [x('-a'), ['tag', '-m', 'y', 'v'], x('--allow-empty', '--author=A <a@b>')];
  const { git, rifty } = await both((r) => edits(r), lines, '', env);
  expect(rifty).toEqual(git);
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

it('what a revert or a merge left behind is gone after the commit', async () => {
  const left = ['REVERT_HEAD', 'MERGE_MSG', 'SQUASH_MSG', 'AUTO_MERGE', 'ORIG_HEAD'];
  installMemoryFs();
  load(base, '/r');
  const shell = new Shell({ cwd: '/r', env: ENV });
  const run = await shell.run(
    `for f in ${left.join(' ')}; do git rev-parse HEAD > .git/$f; done; git commit --allow-empty -qm x; ls .git`,
  );
  expect(run.stdout.split('\n').filter((name) => left.includes(name))).toEqual(['ORIG_HEAD']);
});

it('a commit that fails leaves the index, HEAD and the files', async () => {
  const from = join(root, 'fails');
  cpSync(base, from, { recursive: true });
  edits(new Repo(from)).write('b', '4\n').write('t', '1\n');
  const before = state(from);
  let serial = 0;
  /** Whether a fault was met: from the `nth` call on such a path, or in that one alone. */
  const met = async (line: string, verb: string, place: string, nth: number, once: boolean) => {
    installMemoryFs();
    load(from, '/r');
    type Verb = (path: string, ...rest: unknown[]) => unknown;
    const fs = syncMirror() as unknown as Record<string, Verb>;
    const real = fs[verb] as Verb;
    let calls = 0;
    fs[verb] = function (path, ...rest) {
      const hit = path.startsWith(place) && calls++ >= nth;
      if (hit && (!once || calls === nth + 1)) throw new VfsError('EIO', path);
      return real.call(this, path, ...rest);
    };
    const run = await new Shell({ cwd: '/r', env: ENV }).run(`git commit ${line}`);
    fs[verb] = real;
    if (calls <= nth) return false;
    const to = join(root, `failed${serial++}`);
    save('/r', to);
    const what = `${line}: ${verb} ${place} ${nth}`;
    expect(run.exitCode, what).toBe(1);
    expect(state(to), what).toEqual(before);
    return true;
  };
  for (const line of ['-am x', '-m x a b t', '--amend -am x', '-i -m x a t']) {
    // From each write on: a disk that is full stays full.
    let from = 0;
    while (await met(line, 'writeFileSync', '/r/.git/', from, false)) from++;
    expect(from).toBeGreaterThan(3);
    // The first is the read of `git status`.
    let nth = 0;
    while (await met(line, 'readFileBytesSync', '/r/t', nth, true)) nth++;
    expect(nth).toBeGreaterThan(1);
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
    '@0 Z',
    '@5 +01:00',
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

it('the message in another encoding, or with a NUL byte, is refused', async () => {
  const setup = (r: Repo) => {
    edits(r).write('nul', 'a\0b\n');
    writeFileSync(join(r.dir, 'latin'), new Uint8Array([0x63, 0xe9, 0x0a]));
  };
  const { git, rifty } = await both(setup, [c('-aF', 'nul')]);
  expect(rifty).toEqual(git);
  const { rifty: other } = await both(setup, [c('-aF', 'latin'), ['status', '-s']]);
  expect(other.said).toMatchObject([
    { code: 128, err: expect.stringContaining('git.commit.encoding') },
    { out: ' M a\nM  b\n?? latin\n?? nul\n' },
  ]);
  const old = (r: Repo) => {
    setup(r);
    r.git('-c', 'i18n.commitEncoding=latin1', 'commit', '-q', '--amend', '-F', 'latin');
  };
  const { rifty: kept } = await both(old, [c('--amend', '--no-edit')]);
  expect(kept.said).toMatchObject([
    { code: 128, err: expect.stringContaining('git.commit.encoding') },
  ]);
});

it('a name in the index that is not UTF-8 is refused, not changed', async () => {
  const setup = (r: Repo) => {
    const oid = native(r.dir, ['rev-parse', 'HEAD:a']).out.trim();
    writeFileSync(join(r.dir, 'names'), Buffer.from(`100644 ${oid}\tf\xff\0`, 'latin1'));
    execFileSync('git', ['update-index', '-z', '--index-info'], {
      cwd: r.dir,
      input: readFileSync(join(r.dir, 'names')),
    });
    r.rm('names').write('b', '3\n');
  };
  const { rifty } = await both(setup, [x('b'), x('-a')]);
  const refused = { code: 128, err: expect.stringContaining('git.index.name') };
  expect(rifty.said).toMatchObject([refused, refused]);
  const before = await both(setup, []);
  expect([rifty.refs, rifty.index]).toEqual([before.git.refs, before.git.index]);
});

it('names in the last commit that are not UTF-8 are refused by path, not made one', async () => {
  const named = (names: string[]) => (r: Repo) => {
    const oid = native(r.dir, ['rev-parse', 'HEAD:a']).out.trim();
    const list = names.map((name) => `100644 ${oid}\t${name}\0`).join('');
    execFileSync('git', ['update-index', '-z', '--index-info'], {
      cwd: r.dir,
      input: Buffer.from(list, 'latin1'),
    });
    r.git('commit', '-qm', 'names').git('read-tree', 'HEAD~').write('b', '3\n');
  };
  const { rifty } = await both(named(['f\xfe', 'f\xff']), [x('b')]);
  expect(rifty.said).toMatchObject([{ code: 128, err: expect.stringContaining('git.tree.name') }]);
  // U+FFFD itself is a name.
  const { git, rifty: kept } = await both(named(['f\xef\xbf\xbd']), [x('b')]);
  expect(kept).toEqual(git);
});

it('an encoding of the configuration that is not UTF-8 is refused', async () => {
  for (const [name, code] of [
    ['ISO-8859-1', 128],
    ['utf8', 0],
    ['UTF-8', 0],
  ] as const) {
    const setup = (r: Repo) => edits(r).git('config', 'i18n.commitEncoding', name);
    const { git, rifty } = await both(setup, [x()]);
    expect(rifty.said, name).toMatchObject([{ code }]);
    if (code === 0) expect(rifty).toEqual(git);
  }
});

it('a branch whose file says nothing is broken, not new', async () => {
  for (const text of ['', 'garbage\n']) {
    const { git, rifty } = await both(
      (r) => edits(r).write('.git/refs/heads/main', text),
      [x(), x('-a')],
    );
    expect(rifty.said, text).toEqual(git.said);
    expect([rifty.index, rifty.refs]).toEqual([git.index, git.refs]);
  }
});

it('a repository rifty made keeps the executable bit', async () => {
  installMemoryFs();
  const fs = syncMirror();
  fs.mkdirSync('/r', { recursive: true });
  const shell = new Shell({ cwd: '/r', env: ENV });
  let serial = 0;
  const after = async (mode: number, line: string): Promise<string> => {
    if (mode) fs.chmodSync('/r/run', mode);
    const run = await shell.run(line);
    expect(run.exitCode, run.stderr).toBe(0);
    const to = join(root, `made${serial++}`);
    save('/r', to);
    return native(to, ['ls-tree', 'HEAD', 'run']).out.slice(0, 6);
  };
  const made = 'git init && echo 1 > run && git add . && git commit -qm one';
  expect(await after(0, made)).toBe('100644');
  expect(await after(0o755, 'git commit -qam mode')).toBe('100755');
  expect(await after(0o644, 'echo 2 > run && git commit -qm path run')).toBe('100644');
  expect(await after(0o755, 'echo 3 > run && git commit -qam both')).toBe('100755');
});

it('a commit made whose last steps fail says so', async () => {
  const fs = () => syncMirror() as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const [verb, line, at] of [
    ['renameSync', '-qam', ''],
    ['readFileBytesSync', '-qam', ''],
    // The hooks are looked up; the summary reads the objects.
    ['readFileBytesSync', '-am', '/objects/'],
  ] as const) {
    installMemoryFs();
    load(base, '/r');
    syncMirror().writeFileSync('/r/a', new TextEncoder().encode('3\n'));
    const [real, write] = [fs()[verb], fs().writeFileSync];
    let moved = false;
    fs().writeFileSync = function (path, ...rest) {
      moved ||= path === '/r/.git/refs/heads/main';
      return write?.call(this, path, ...rest);
    };
    fs()[verb] = function (path, ...rest) {
      if (moved && String(path).includes(at)) throw new VfsError('EIO', String(path));
      return real?.call(this, path, ...rest);
    };
    const run = await new Shell({ cwd: '/r', env: ENV }).run(`git commit ${line} x`);
    fs()[verb] = real as () => unknown;
    expect(run.exitCode, verb).toBe(1);
    const to = join(root, `half-${verb}${line}`);
    save('/r', to);
    const [oid, subject] = native(to, ['log', '-1', '--format=%H %s']).out.trim().split(' ');
    expect(subject, verb).toBe('x');
    expect(run.stderr, verb).toContain(`the commit ${oid} is made`);
  }
});

it('a commit.cleanup of the configuration rifty lacks is refused', async () => {
  for (const [mode, code] of [
    ['strip', 128],
    ['verbatim', 128],
    ['whitespace', 0],
    ['scissors', 0],
  ] as const) {
    const { git, rifty } = await both((r) => edits(r).git('config', 'commit.cleanup', mode), [x()]);
    expect(rifty.said, mode).toMatchObject([{ code }]);
    if (code === 0) expect(rifty).toEqual(git);
  }
});

it('an index split in two files is refused', async () => {
  const setup = (r: Repo) => edits(r).git('update-index', '--split-index');
  const { rifty } = await both(setup, [x('-aq'), x('-q')]);
  const refused = { code: 128, err: expect.stringContaining('git.index.link') };
  expect(rifty.said).toMatchObject([refused, refused]);
  expect(rifty.refs).toBe((await both(setup, [])).rifty.refs);
});

it.each<[string, string[][]]>([
  ['a file git leaves out of the disk', [['status'], ['sparse-checkout', 'set', 'none']]],
  ['a file whose change git passes over', [['update-index', '--skip-worktree', 'a']]],
  ['a name without its bytes', [['add', '-N', 'new']]],
  ['version 4', [['update-index', '--index-version', '4']]],
])('an index of a version rifty does not read stops every verb: %s', async (_, commands) => {
  const setup = (r: Repo) => {
    r.write('new', '1\n').write('a', '3\n');
    for (const command of commands) r.git(...command);
  };
  const verbs = ['status', 'add .', 'add a', 'commit -qam x', 'rm --cached a', 'mv a z', 'diff'];
  verbs.push('stash', 'restore a', 'checkout -- a', 'reset --hard', 'switch -c z HEAD~1');
  const { rifty } = await both(
    setup,
    verbs.map((verb) => verb.split(' ')),
  );
  const { said, ...after } = rifty;
  const named = expect.stringContaining('git.index.version-');
  expect(said).toMatchObject(verbs.map(() => ({ code: expect.not.closeTo(0), err: named })));
  const { said: _none, ...before } = (await both(setup, [])).rifty;
  expect(after).toEqual(before);
});

it('a commit whose object is lost is no first commit', async () => {
  const { git, rifty } = await both(
    (r) => {
      const oid = native(r.dir, ['rev-parse', 'HEAD']).out.trim();
      edits(r).rm(`.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`);
    },
    [x('-q')],
  );
  expect(git.said).toMatchObject([{ code: 128 }]);
  expect(rifty.said).toMatchObject([{ code: expect.not.closeTo(0) }]);
  expect(rifty.refs).toBe(git.refs);
});

it('--no-verify asks for no pre-commit and no commit-msg; commit -a names the other hooks', async () => {
  const hooks = (r: Repo) => {
    for (const name of ['pre-commit', 'commit-msg', 'post-commit'])
      edits(r).write(`.git/hooks/${name}`, '#!/bin/sh\n').chmod(`.git/hooks/${name}`, 0o755);
  };
  const lines = [x('-an'), c('-a', '--amend', '--no-edit', '--no-verify')];
  const { git, rifty } = await both(hooks, lines);
  const err = 'warning: git hooks do not run in rifty: skipped post-commit (.git/hooks)\n';
  expect(rifty.said).toEqual(git.said.map((said) => ({ ...(said as object), err })));
  expect(rifty.refs).toBe(git.refs);
});

it('--no-verify asks for no pre-commit and no commit-msg; post-commit still runs', async () => {
  const hooks = (r: Repo) => {
    for (const name of ['pre-commit', 'commit-msg', 'post-commit'])
      edits(r)
        .write(`.git/hooks/${name}`, '#!/bin/sh\necho "$0"\n')
        .chmod(`.git/hooks/${name}`, 0o755);
  };
  const lines = [x('-n'), c('--amend', '--no-edit', '--no-verify')];
  const { git, rifty } = await both(hooks, lines);
  expect(rifty.said).toEqual(git.said);
  expect(rifty.refs).toBe(git.refs);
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

it('a merge of several branches not finished is refused, a branch of that name is none', async () => {
  const { rifty } = await both(
    (r) => {
      const oid = native(r.dir, ['rev-parse', 'HEAD']).out;
      edits(r).write('.git/MERGE_HEAD', oid + oid);
    },
    [x()],
  );
  expect(rifty.said).toMatchObject([
    { code: 128, err: expect.stringContaining('git.commit.MERGE_HEAD') },
  ]);
  const { git, rifty: free } = await both((r) => edits(r).git('branch', 'MERGE_HEAD'), [x()]);
  expect(free).toEqual(git);
});

it('what git has and rifty lacks is refused by name, and nothing is staged', async () => {
  const { rifty } = await both(
    (r) => edits(r),
    [
      x('-a', '-s'),
      x('-a', '--date', '2020-01-01'),
      x('--fixup', 'HEAD'),
      x('*'),
      x('--author', 'someone', '-a'),
      x('--author', 'A <a@b', '-a'),
      x('-a', '--dry-run'),
      x('-ae'),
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
    refused('git.commit.author'),
    refused('git.commit.dry-run'),
    refused('git.commit.edit'),
    { out: ' M a\nM  b\n' },
  ]);
});
