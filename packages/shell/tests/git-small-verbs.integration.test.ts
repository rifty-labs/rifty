/** `git tag`, `git mv`, `git clone`'s line and what stands before the verb, beside the host's git. */
import { join } from 'node:path';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, base, load, native, root, save, session } from './_host-git.ts';

beforeAll(() => {
  const repo = new Repo(base);
  repo.mkdir('.').git('init', '-q', '-b', 'main');
  repo.write('a', '1\n').write('b', '2\n').write('d/c', '3\n').mkdir('d/e');
  repo.git('add', '.').git('commit', '-qm', 'one').git('tag', '-m', 'note', 'noted');
  repo.write('a', '2\n').git('commit', '-qam', 'two').write('un', 'u\n');
});

const t = (...args: string[]): string[] => ['tag', ...args];
const mv = (...args: string[]): string[] => ['mv', ...args];
const same = (r: Repo): Repo => r;

const ROWS: Record<string, [setup: (r: Repo) => unknown, lines: string[][], cwd?: string]> = {
  'tag: made': [
    same,
    [
      t('v1'),
      t('v0', 'HEAD~'),
      t('of', 'noted'),
      t('-m', 'on it', 'over', 'noted'),
      t('-am', 'x', 'w'),
      t('--no-sign', 'y'),
      t('refs/tags/z'),
      t('@'),
      t(),
    ],
  ],
  'tag: the message is tidied': [
    same,
    [t('-m', '\n# gone\n a  \n\n\n\nb # stays\n', '-m', 'c', 'v')],
  ],
  'tag: refusals': [
    (r) => r.git('tag', 'v1'),
    [
      t('v1'),
      t('-m', 'x', 'v1'),
      t('v2', 'nope'),
      t('v2', 'HEAD~9'),
      t('HEAD'),
      t('a..b'),
      t('a b'),
      t(''),
      t('--', '-x'),
      t('v2', 'HEAD', 'more'),
      t('-a'),
      t('-m', 'x'),
      t('-f'),
      t('-d', '-f', 'v1'),
      t('-m'),
      t('--nope'),
      t('-Z'),
    ],
  ],
  'tag: forced': [
    (r) => r.git('tag', 'v1', 'HEAD~'),
    [t('-f', 'v1', 'HEAD~'), t('-f', 'v1'), t('-f', '-m', 'x', 'v1'), t('--force', 'new')],
  ],
  'tag: deleted': [
    (r) => r.git('tag', 'v1').git('branch', 'side'),
    [t('-d', 'nope', 'v1', 'noted'), t('-d'), t('--delete', 'side'), t()],
  ],
  'tag: no commit yet': [(r) => r.git('checkout', '-q', '--orphan', 'z'), [t('v1'), t()]],
  mv: [
    same,
    [
      mv('a', 'z'),
      mv('-v', 'z', 'd'),
      mv('--verbose', 'b', 'd/'),
      mv('-v', '--', 'd/b', 'd/e/-x'),
      mv('d/c', '.'),
    ],
  ],
  'mv keeps what is staged apart from what is not': [
    (r) => r.write('a', '3\n').git('add', 'a').write('a', '4\n').chmod('b', 0o755),
    [mv('a', 'z'), mv('b', 'y')],
  ],
  'mv from a directory': [same, [mv('-v', 'c', '../z'), mv('-v', '../z', 'e')], 'd'],
  'mv -n': [same, [mv('-n', 'a', 'z'), mv('-nvf', 'a', 'b'), mv('--dry-run', 'nope', 'z')]],
  'mv -f': [
    same,
    [mv('-f', 'a', 'un'), mv('-vf', 'un', 'b'), mv('-f', 'b', 'q'), mv('-f', 'q', 'q')],
  ],
  'mv: refusals': [
    (r) => r.mkdir('e/a'),
    [
      mv('-f', 'a', 'e'),
      mv('d', 'd/x'),
      mv('d', 'd'),
      mv('a', 'no/b'),
      mv('a', 'no/'),
      mv('a', 'b/'),
      mv('a', 'b/c'),
      mv('un', 'x'),
      mv('nope', 'a'),
      mv('nope', 'd'),
      mv('un', 'a'),
      mv('a', 'b'),
      mv('a', 'un'),
      mv('a', 'a'),
      mv('a', './'),
      mv('', 'x'),
      mv('a', '../x'),
      mv('../x', 'a'),
      mv('a'),
      mv(),
      mv('--nope', 'a', 'b'),
      mv('-Z'),
    ],
  ],
  'clone: a wrong line': [
    same,
    [
      ['clone'],
      ['clone', '--'],
      ['clone', '--', 'http://localhost:1/a', 'b', 'c'],
      ['clone', '--nope'],
      ['clone', '--depth'],
      ['clone', '--depth', '0', 'http://localhost:1/a'],
      ['clone', '--depth=-1', 'http://localhost:1/a'],
      ['clone', '-q', '--', 'http://localhost:1/a', 'd'],
    ],
  ],
  'before the verb': [
    (r) => r.link('d/e', 'link').write('d/f', '').git('add', 'd/f'),
    [
      ['-C', 'd', 'mv', '-v', 'c', 'k'],
      ['-C', 'd', '-C', 'e', 'mv', '-v', '../k', '.'],
      ['--no-pager', '-C', '', '-P', '--no-optional-locks', 'tag'],
      ['-C', 'link', 'mv', '-v', '../f', '.'],
      ['-C', 'nope', 'tag'],
      ['-C', 'nope', '--version'],
      ['-C', 'a', 'tag'],
      ['-C'],
      ['--nope', 'tag'],
      ['-Z'],
    ],
  ],
};

describe('beside git', () => {
  for (const [name, [setup, lines, cwd]] of Object.entries(ROWS)) {
    it(name, async () => {
      const { git, rifty } = await session(setup, lines, cwd, {
        TZ: 'UTC',
        GIT_COMMITTER_DATE: '1600000000',
      });
      expect(rifty).toEqual(git);
    });
  }
});

it('the version, wherever it is asked', async () => {
  const VERSION = 'git version 2.53.0\n';
  installMemoryFs();
  const shell = new Shell({ cwd: '/', env: ENV });
  for (const line of ['--version', '-v', 'version', '--version status', '--no-pager version x']) {
    // The host's own number may be another.
    expect(native(base, line.split(' ')).out).toMatch(/^git version \d+\.\d+/);
    expect((await shell.run(`git ${line}`)).stdout, line).toBe(VERSION);
  }
});

it('what git has and rifty lacks is refused by name', async () => {
  installMemoryFs();
  load(base, '/r');
  const shell = new Shell({ cwd: '/r', env: ENV });
  for (const [line, name] of Object.entries({
    'tag -a v': 'git.tag.editor',
    'tag -s v': 'git.tag.sign',
    'tag -F f v': 'git.tag.file',
    'tag -n': 'git.tag.lines',
    'tag --contains HEAD': 'git.tag.contains',
    'tag --no-merged main': 'git.tag.no-merged',
    'tag -l v': 'git.tag.list',
    'tag --sort=refname': 'git.tag.sort',
    'tag v HEAD^{}': 'git.revspec.peel',
    'tag v2./x': 'git.tag.name',
    'tag v\u00a0': 'git.tag.name',
    'mv a b d': 'git.mv.args',
    'mv d x': 'git.mv.directory',
    'mv -k a x': 'git.mv.k',
    'clone -b main http://localhost:1/r x': 'git.clone.branch',
    'clone --bare http://localhost:1/r x': 'git.clone.bare',
    '-c a.b=1 status': 'git.c',
    '--git-dir=.git status': 'git.git-dir',
    '-p status': 'git.p',
    'version --build-options': 'git.version.build-options',
  })) {
    const run = await shell.run(`git ${line}`);
    expect([line, run.exitCode, run.stdout], run.stderr).toEqual([line, 128, '']);
    expect(run.stderr).toMatch(
      new RegExp(`Not implemented: ${name.replaceAll('.', '\\.')}(?![\\w-])`),
    );
  }
  expect((await shell.run('git tag; git status --short')).stdout).toBe('noted\n?? un\n');
});

it('clone -q says no more than what went wrong', async () => {
  installMemoryFs();
  const shell = new Shell({ cwd: '/', env: ENV });
  const [told, quiet] = [
    await shell.run('git clone http://localhost:1/a x'),
    await shell.run('git clone -q http://localhost:1/a y'),
  ];
  expect(told.stderr).toBe(`Cloning into 'x'...\n${quiet.stderr}`);
  expect(quiet.exitCode).toBe(128);
});

const ASKED = [
  '',
  '--no-tags',
  '--single-branch --no-tags',
  '--depth 1 --no-single-branch --no-tags',
  '--single-branch',
  '--depth 1',
  '--depth 2',
  '--depth 1 --no-tags',
];
it.runIf(gitHttpBackendAvailable())('clone asks the server for what its options say', async () => {
  const up = new Repo(join(root, 'up'));
  up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
  up.git('commit', '-qm', 'one').git('branch', 'side').git('tag', 'v1');
  up.git('tag', '-am', 'm', 'va1');
  up.write('a', '2\n').git('commit', '-qam', 'two').git('tag', 'v2').git('tag', '-am', 'm', 'va2');
  up.git('checkout', '-q', 'side').write('b', '').git('add', '.').git('commit', '-qm', 'side');
  up.git('tag', 'vs').git('checkout', '-q', 'main');
  const { server, port } = await startGitServer(root);
  const url = `http://localhost:${port}/up/.git`;
  const refs = ['for-each-ref', '--format=%(refname) %(objectname)'];
  try {
    for (const [n, options] of ASKED.entries()) {
      const [host, back] = [join(root, `cloned${n}`), join(root, `back${n}`)];
      native(root, [
        'clone',
        '-q',
        ...options.split(' ').filter(Boolean),
        `file://${up.dir}`,
        host,
      ]);
      installMemoryFs();
      const run = await new Shell({ cwd: '/', env: ENV }).run(
        `git clone -q ${options} -- ${url} r`,
      );
      expect(run, options).toMatchObject({ exitCode: 0, stdout: '', stderr: '' });
      save('/r', back);
      expect(native(back, refs).out, options).toBe(native(host, refs).out);
      expect(native(back, ['rev-list', '--all']).out, options).toBe(
        native(host, ['rev-list', '--all']).out,
      );
      const follows = ['config', '--get-all', 'remote.origin.fetch'];
      expect(native(back, follows).out, options).toBe(native(host, follows).out);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it.runIf(gitHttpBackendAvailable())('a clone of one branch stays with it', async () => {
  const up = new Repo(join(root, 'one'));
  up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
  up.git('commit', '-qm', 'one').git('branch', 'side');
  const { server, port } = await startGitServer(root);
  const host = join(root, 'one-host');
  native(root, ['clone', '-q', '--depth', '1', `file://${up.dir}`, host]);
  installMemoryFs();
  const shell = new Shell({ cwd: '/', env: ENV });
  const run = (line: string) => shell.run(`git ${line}`);
  try {
    expect((await run(`clone -q --depth 1 http://localhost:${port}/one/.git r`)).exitCode).toBe(0);
    for (const [n, line] of ['fetch', 'pull -q', 'fetch origin side'].entries()) {
      for (const branch of ['side', 'main'])
        up.git('checkout', '-q', branch).git(
          'commit',
          '-q',
          '--allow-empty',
          '-m',
          `${branch}${n}`,
        );
      expect(native(host, line.split(' ')).code).toBe(0);
      expect((await run(`-C r ${line.replace(' -q', '')}`)).exitCode, line).toBe(0);
      const back = join(root, `one-back${n}`);
      save('/r', back);
      const refs = ['for-each-ref', '--format=%(refname) %(objectname)'];
      expect(native(back, refs).out, line).toBe(native(host, refs).out);
      const has = (branch: string) =>
        native(back, ['cat-file', '-t', native(up.dir, ['rev-parse', branch]).out.trim()]).code;
      expect([has('main'), has('side')], line).toEqual(
        line === 'fetch origin side' ? [128, 0] : [0, 128],
      );
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
