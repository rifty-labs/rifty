/** `git status` and `git init` beside the host's git: the same line, the same repository. */
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, base, load, native, root } from './_host-git.ts';

const at = (repo: Repo, message: string, parent: string): string =>
  native(repo.dir, ['commit-tree', '-p', parent, '-m', message, 'HEAD^{tree}']).out.trim();
const follow = (repo: Repo, oid: string): Repo =>
  repo
    .git('config', 'remote.origin.url', '/x')
    .git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
    .git('config', 'branch.main.remote', 'origin')
    .git('config', 'branch.main.merge', 'refs/heads/main')
    .git('update-ref', 'refs/remotes/origin/main', oid);

beforeAll(() => {
  const repo = new Repo(base);
  repo.mkdir('.').git('init', '-q', '-b', 'main');
  repo.write('a', '1\n').write('d/e/f', '1\n').write('d/g', '1\n').write('sp f', '1\n');
  repo
    .git('add', '.')
    .git('commit', '-qm', 'one')
    .git('commit', '-q', '--allow-empty', '-m', 'two');
});

const work = (r: Repo): Repo =>
  r
    .write('a', '2\n')
    .rm('d/e/f')
    .write('sp f', '2\n')
    .git('add', 'sp f')
    .write('sp f', '3\n')
    .write('new', '1\n')
    .write('u/x', '1\n')
    .write('u/v/y', '1\n')
    // `-` and `.` sort before the `/` of `d/` and `u/`.
    .write('u-z', '1\n')
    .write('d.x', '1\n')
    .git('add', 'd.x');
const names = (r: Repo): Repo =>
  ['ж/ы', 'q"uo', 't\tb', 'n/sp ace', 'line\nfeed', '\x7f', '\x01']
    .reduce((repo, name) => repo.write(name, '1\n'), r)
    .write('é', '1\n')
    .git('add', 'é');

const unborn = (r: Repo): Repo =>
  follow(r, 'HEAD').git('rm', '-rfq', '.').git('update-ref', '-d', 'HEAD');

const STATES: Record<string, (r: Repo) => unknown> = {
  clean: () => {},
  'changes everywhere': work,
  'names that need quotes': names,
  'the same with core.quotePath=false': (r) => names(r).git('config', 'core.quotePath', 'false'),
  'the same with core.quotePath=off': (r) => names(r).git('config', 'core.quotePath', 'off'),
  'only untracked files': (r) => r.write('u/x', '1\n').write('d/e/new', '1\n'),
  'status.showUntrackedFiles=no': (r) =>
    r.write('u/x', '1\n').git('config', 'status.showUntrackedFiles', 'no'),
  'status.showUntrackedFiles=false': (r) =>
    r.write('u/x', '1\n').git('config', 'status.showUntrackedFiles', 'false'),
  'status.showUntrackedFiles=2': (r) =>
    r.write('u/x', '1\n').git('config', 'status.showUntrackedFiles', '2'),
  'settings without a value': (r) => {
    const path = join(names(r).dir, '.git/config');
    const bare = '[status]\n\tshowUntrackedFiles\n[core]\n\tquotePath\n';
    r.write('.git/config', readFileSync(path, 'utf8') + bare);
  },
  'core.quotePath with no word': (r) => names(r).git('config', 'core.quotePath', ''),
  'core.quotePath with a word git does not have': (r) =>
    names(r).git('config', 'core.quotePath', 'wat'),
  'an unstaged edit alone': (r) => r.write('a', '2\n'),
  'staged alone': (r) => r.write('a', '2\n').git('add', 'a'),
  'out of the index, still on the disk': (r) => r.git('rm', '-rq', '--cached', 'd'),
  'a directory where a file was': (r) => r.rm('a').write('a/b', '1\n'),
  'an ignored file beside a new one': (r) =>
    r
      .write('.gitignore', '*.log\n')
      .write('u/x', '1\n')
      .write('u/y.log', '1\n')
      .write('w/z.log', ''),
  'no commit yet': (r) => r.git('checkout', '-q', '--orphan', 'fresh').git('rm', '-rfq', '.'),
  'no commit yet, one file staged': (r) =>
    r.git('checkout', '-q', '--orphan', 'fresh').git('rm', '-rq', '--cached', 'd'),
  'level with its upstream': (r) => follow(r, 'HEAD'),
  'ahead of its upstream': (r) => follow(r, 'HEAD~1').write('a', '2\n'),
  'behind its upstream': (r) => follow(r, at(r, 'theirs', at(r, 'theirs', 'HEAD'))),
  'both ahead and behind': (r) => follow(r, at(r, 'theirs', 'HEAD~1')),
  'its upstream gone': (r) => follow(r, 'HEAD').git('update-ref', '-d', 'refs/remotes/origin/main'),
  'its upstream gone, a branch here has its name': (r) =>
    follow(r, 'HEAD')
      .git('branch', 'origin/main')
      .git('update-ref', '-d', 'refs/remotes/origin/main'),
  'no commit yet, its upstream has some': unborn,
  'a clone of an empty repository': (r) =>
    unborn(r).git('update-ref', '-d', 'refs/remotes/origin/main'),
  'its remote kept under another name': (r) =>
    follow(r, 'HEAD~1')
      .git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/up/*')
      .git('update-ref', 'refs/remotes/up/main', at(r, 'theirs', 'HEAD')),
  'its remote fetches another branch alone': (r) =>
    follow(r, 'HEAD~1').git('config', 'remote.origin.fetch', '+refs/heads/x:refs/remotes/origin/x'),
  ...Object.fromEntries(
    Object.entries({
      'a tab before =': (text: string) => text.replaceAll(' = ', '\t= '),
      'a comment after a header': (text: string) => text.replaceAll(/^(\[.*)$/gm, '$1 # mine'),
      'a line that goes on with \\': (text: string) =>
        text.replace('merge = refs/', 'merge = refs/\\\n'),
      'a value in quotes with an escape': (text: string) =>
        text.replace('url = /x', 'url = "/x \\"y\\\\"\n\tmine = a\\tb'),
      'names in capitals': (text: string) =>
        text.replace('[branch ', '[Branch ').replace('merge =', 'Merge ='),
      'the header [branch.main]': (text: string) =>
        text.replace('[branch "main"]', '[branch.main]'),
      'a setting on the line of its header': (text: string) =>
        text.replace('[branch "main"]\n\t', '[branch "main"] '),
    }).map(([name, edit]) => [
      `a config with ${name}`,
      (r: Repo) => {
        const path = join(follow(r, 'HEAD~1').dir, '.git/config');
        const [text, edited] = [readFileSync(path, 'utf8'), edit(readFileSync(path, 'utf8'))];
        if (text === edited) throw new Error(`${name}: nothing to change`);
        r.write('.git/config', edited);
      },
    ]),
  ),
  'an upstream, and a config that includes a file': (r) =>
    follow(r, 'HEAD~1').git('config', 'include.path', 'none'),
  ...Object.fromEntries(
    // Of `remote` git takes the last, of `merge` the first.
    ['on', 'off', '', undefined].flatMap((value) =>
      ['remote = .', 'merge = refs/heads/x'].map((line) => [
        `extensions.worktreeConfig ${value}, ${line} in config.worktree`,
        (r: Repo) => {
          follow(r, 'HEAD~1').write('.git/config.worktree', `[branch "main"]\n\t${line}\n`);
          if (value !== undefined) r.git('config', 'extensions.worktreeConfig', value);
        },
      ]),
    ),
  ),
  'an upstream in config.worktree alone': (r) =>
    follow(r, 'HEAD~1')
      .git('config', 'extensions.worktreeConfig', 'true')
      .git('config', '--unset', 'branch.main.merge')
      .git('config', '--worktree', 'branch.main.merge', 'refs/heads/main'),
  'following a tag with a message': (r) =>
    follow(r, 'HEAD~1')
      .git('tag', '-m', 'x', 'v1', 'HEAD~1')
      .git('config', 'branch.main.remote', '.')
      .git('config', 'branch.main.merge', 'refs/tags/v1'),
  'following a ref that is no branch': (r) =>
    follow(r, 'HEAD')
      .git('update-ref', 'refs/other/main', 'HEAD~1')
      .git('config', 'branch.main.remote', '.')
      .git('config', 'branch.main.merge', 'refs/other/main'),
  'following a local branch': (r) =>
    r.git('branch', 'dotted.name/x').git('checkout', '-q', '-b', 'b.c', '--track', 'dotted.name/x'),
};
const FORMS = ['', '-s -b', '--porcelain -b -u --null', '--porcelain', '-uno -sb', '-uall', '-uno'];

let serial = 0;
/** `git status` only reads: one repository answers every form. */
async function answers(setup: (r: Repo) => unknown, forms: readonly string[], cwd = '') {
  const host = join(root, `s${serial++}`);
  cpSync(base, host, { recursive: true });
  setup(new Repo(host));
  installMemoryFs();
  load(host, '/r');
  const shell = new Shell({ cwd: join('/r', cwd), env: ENV });
  type Answers = Record<string, { code: number | null; out: string; err: string }>;
  const git: Answers = {};
  const rifty: Answers = {};
  for (const form of forms) {
    const line = `status ${form}`.trimEnd();
    const { code, out, err } = native(join(host, cwd), line.split(' '));
    // Below `usage:` git lists every option.
    git[line] = { code, out, err: err.split('\n')[0]?.replace(/at '.*'/, "at '/r'") ?? '' };
    const run = await shell.run(`git ${line}`);
    rifty[line] = { code: run.exitCode, out: run.stdout, err: run.stderr.split('\n')[0] ?? '' };
  }
  return { git, rifty };
}

it.each(Object.entries(STATES))('git status: %s', async (_name, setup) => {
  const { git, rifty } = await answers(setup, [
    '',
    '-s -b',
    '--porcelain -b -u --null',
    '--porcelain',
    '-uno -sb',
    '-uall',
    '-uno',
  ]);
  expect(rifty).toEqual(git);
});

it('git status: every option rifty takes, and what git refuses', async () => {
  const { git, rifty } = await answers(work, [
    '-z',
    '-sz',
    '--porcelain=v1',
    '--porcelain=1',
    '--porcel',
    '--bra --short',
    '--long',
    '-s --long',
    '--porcelain --no-short',
    '-s --no-branch -b',
    '-b --no-branch -s',
    '-unormal -s',
    '-s --no-renames',
    '-z --no-null -s',
    '-s -uno --no-untracked-files',
    '-s -ufalse',
    '-s --ignore-submodules',
    '-s --ignore-submodules=dirty',
    '--porcelain a',
    '-s -- a u',
    '-s u',
    '-s u/v',
    '-s u/v/y',
    '-s u u/v/y',
    '-s u/v u',
    '-s d',
    '-s nowhere',
    'a',
    '--nope',
    '-Q',
    '-sQ',
    '--branch=x',
    '--porcelain=v3',
    '-unope',
    '-s ../..',
  ]);
  expect(rifty).toEqual(git);
});

it.each([
  ['a line without a name', (text: string) => `${text}[branch "x"]\n\t= 1\n`, 'bad config line 13'],
  [
    'a remote without a value',
    (text: string) => text.replace('remote = origin', 'remote'),
    'branch.main.remote',
  ],
  [
    'a merge without a value',
    (text: string) => text.replace(/merge = .*/, 'merge'),
    'branch.main.merge',
  ],
  [
    'a remote of another branch without a value',
    (text: string) => `${text}[branch "x"]\n\tremote\n`,
    'branch.x.remote',
  ],
  [
    'a fetch without a value',
    (text: string) => text.replace(/fetch = .*/, 'fetch'),
    'remote.origin.fetch',
  ],
  [
    'an extensions.worktreeConfig that is no yes or no',
    (text: string) => `${text}[extensions]\n\tworktreeConfig = wat\n`,
    'extensions.worktreeconfig',
  ],
])('git status: a config git refuses too, %s', async (_name, edit, named) => {
  const { git, rifty } = await answers(
    (r) => {
      const path = join(follow(r, 'HEAD~1').dir, '.git/config');
      r.write('.git/config', edit(readFileSync(path, 'utf8')));
    },
    [''],
  );
  expect([git.status, rifty.status]).toMatchObject([{ code: 128 }, { code: 128, out: '' }]);
  expect(rifty.status?.err).toContain(named);
});

// git's numbers: signed 32 bits, octal, hexadecimal, `k`, `m`, `g`.
it.each(
  ['0x1', '1k', '0K', '010', '08', '-0', '+1', '1kb', '1.0', '0x']
    .concat(['2147483647', '2147483648', '-2147483648', '-2147483649', '1g', '2g'])
    .flatMap((value) => [
      ['core.quotePath', value],
      ['status.showUntrackedFiles', value],
    ]),
)('git status: %s=%s', async (name, value) => {
  const { git, rifty } = await answers((r) => names(r).git('config', name, value), ['-s']);
  const { code, out } = git['status -s'] ?? {};
  expect(rifty['status -s']).toMatchObject({ code, out });
  expect(rifty['status -s']?.err).toContain(code === 0 ? '' : `'${value}'`);
});

// TODO(backlog: shell/git-status-other-forms): git finds the branch.
it('git status: an upstream by a short name is gone, and is named', async () => {
  const { rifty } = await answers(
    (r) =>
      r
        .git('branch', 'dev')
        .git('config', 'branch.main.remote', '.')
        .git('config', 'branch.main.merge', 'dev'),
    ['-sb'],
  );
  expect(rifty['status -sb']).toEqual({ code: 0, out: '## main...dev [gone]\n', err: '' });
});

it.each(['d', 'u', 'u/v'])('git status in %s', async (cwd) => {
  const { git, rifty } = await answers(
    work,
    ['', '-s', '--porcelain', '-z', '-s -z', '-s .', '-s ..', '-s ../a', '-s ../u'],
    cwd,
  );
  expect(rifty).toEqual(git);
});

it('git status: what git has and rifty lacks is refused by name', async () => {
  const lacks = {
    '--ignored': 'ignored',
    '--porcelain=v2': 'porcelain=v2',
    '-v': 'verbose',
    '-M': 'find-renames',
    '--show-stash': 'show-stash',
    '--no-ahead-behind': 'no-ahead-behind',
    '*.ts': 'pathspec',
    ':/a': 'pathspec',
  };
  const { rifty } = await answers(work, Object.keys(lacks));
  for (const [form, name] of Object.entries(lacks)) {
    expect(rifty[`status ${form}`]).toEqual({
      code: 128,
      out: '',
      err: expect.stringContaining(`git.status.${name}`),
    });
  }
});

describe('git init', () => {
  /** The same line in an empty directory of the host and of rifty, `head` being that of `where`. */
  async function inits(where: string, ...lines: string[]) {
    const host = join(root, `i${serial++}`);
    mkdirSync(join(host, 'd'), { recursive: true });
    installMemoryFs();
    load(host, '/r');
    const shell = new Shell({ cwd: '/r', env: ENV });
    const answers = [];
    for (const line of lines) {
      const { code, out, err } = native(host, line.split(' '));
      const run = await shell.run(`git ${line}`);
      const head = join(where, '.git/HEAD');
      answers.push({
        git: {
          code,
          out: out.replace(host, '/r'),
          err: err.split('\n')[0],
          head: existsSync(join(host, head)) && readFileSync(join(host, head), 'utf8'),
        },
        rifty: {
          code: run.exitCode,
          out: run.stdout,
          err: run.stderr.split('\n')[0],
          head:
            syncMirror().existsSync(`/r/${head}`) &&
            new TextDecoder().decode(syncMirror().readFileBytesSync(`/r/${head}`)),
        },
      });
    }
    return answers;
  }
  it.each([
    ['.', '-b trunk'],
    ['.', '--initial-branch=trunk'],
    ['.', '-q -b trunk'],
    ['new/one', '-b trunk new/one'],
    ['d', '-qbtrunk d'],
    ['.', '-b trunk --template='],
    ['.', '--nope'],
    ['.', '-z'],
    ['.', '-b'],
    ['.', '--initial-branch'],
    ['.', '-b a..b'],
    ['.', 'one two'],
  ])('in %s: git init %s', async (where, form) => {
    for (const { git, rifty } of await inits(where, `init ${form}`)) expect(rifty).toEqual(git);
  });
  it.each(['', '-b other', '-b a..b', '-q'])('again: git init %s', async (form) => {
    const lines = ['init -q -b trunk', `init ${form}`.trimEnd()];
    for (const { git, rifty } of await inits('.', ...lines)) expect(rifty).toEqual(git);
  });
  it.each(['--bare', '--shared', '--template=/t', '--separate-git-dir=/g'])(
    'git init %s is refused by name',
    async (form) => {
      installMemoryFs();
      const run = await new Shell({ cwd: '/', env: ENV }).run(`git init ${form}`);
      expect(run).toMatchObject({ exitCode: 128, stdout: '' });
      expect(run.stderr).toContain(`git.init.${form.slice(2).split('=')[0]}`);
      expect(syncMirror().existsSync('/.git')).toBe(false);
    },
  );
});

it('an option nobody has: every verb names it and changes nothing', async () => {
  const verbs =
    'status add commit log diff checkout switch restore config reset show tag remote ls-remote rm mv ' +
    'merge cherry-pick revert apply stash fetch pull push init clone';
  installMemoryFs();
  load(base, '/r');
  const shell = new Shell({ cwd: '/r', env: ENV });
  for (const verb of verbs.split(' ')) {
    for (const flag of ['--no-such-flag', '-Z']) {
      const run = await shell.run(`git ${verb} ${flag}`);
      expect(run, `${verb} ${flag}`).toMatchObject({
        stdout: '',
        stderr: expect.stringContaining(flag.replace(/^-+/, '')),
      });
      expect(run.exitCode, verb).toBeGreaterThanOrEqual(128);
    }
  }
  expect((await shell.run('git status --porcelain')).stdout).toBe('');
});
