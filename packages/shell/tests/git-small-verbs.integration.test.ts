/** `git tag`, `git mv`, `git clone`'s line and what stands before the verb, beside the host's git. */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackend, gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, base, load, native, root, save, session, state } from './_host-git.ts';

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
      t('--no-c', 'x'),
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
  'tag: a name twice, beside a taken one, an object that is not there': [
    (r) => r.git('tag', 'v/1').git('tag', 'n').git('pack-refs', '--all'),
    [
      t('-d', 'noted', 'noted'),
      t('-d', 'n', 'nope', 'n'),
      t('v'),
      t('-f', 'v'),
      t('n/1'),
      t('n2', '1'.repeat(40)),
      t('-f', 'n', '1'.repeat(40)),
      t('-m', 'x', 'n2', '1'.repeat(40)),
      t(),
    ],
  ],
  'tag: a name whose directory is empty': [
    (r) => r.git('tag', 'v/1/2'),
    [t('-d', 'v/1/2'), t('v'), t()],
  ],
  'tag: no advice when it is off': [
    (r) => r.git('config', 'advice.nestedTag', 'false'),
    [t('-m', 'x', 'over', 'noted')],
  ],
  'tag: signing overruled': [
    (r) => r.git('config', 'tag.gpgSign', 'true'),
    [t('--no-sign', 'v'), t('--no-sign', '-m', 'x', 'w'), t()],
  ],
  'tag: signing not asked for': [
    (r) => r.git('config', 'tag.forceSignAnnotated', 'true'),
    [t('v'), t('-a', '-m', 'x', 'w'), t()],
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
  'mv from a directory': [same, [mv('c', ''), mv('-v', 'c', '../z'), mv('-v', '../z', 'e')], 'd'],
  'mv -n': [same, [mv('-n', 'a', 'z'), mv('-nvf', 'a', 'b'), mv('--dry-run', 'nope', 'z')]],
  'mv -f': [
    same,
    [mv('-f', 'a', 'un'), mv('-vf', 'un', 'b'), mv('-f', 'b', 'q'), mv('-f', 'q', 'q')],
  ],
  'mv and a link to a directory': [
    (r) => r.write('d/e/a', 'mine\n').link('d/e', 'ld').link('nope', 'dl').git('add', 'ld', 'dl'),
    [mv('a', 'ld'), mv('a', 'ld/'), mv('a', 'dl/'), mv('-f', 'a', 'ld'), mv('-f', 'b', 'dl')],
  ],
  'mv behind a link': [
    (r) => r.write('d/e/a', 'old\n').link('d/e', 'ld').git('add', 'ld'),
    [mv('-f', 'a', 'ld/')],
  ],
  'mv into a directory where a link has the name': [
    (r) => r.mkdir('k').link('../d/e', 'k/a').link('../d/e', 'k/b').git('add', 'k'),
    [mv('a', 'k'), mv('-f', 'a', 'k'), mv('-f', 'b', 'k/')],
  ],
  'mv of a conflicted file': [
    (r) =>
      r
        .git('checkout', '-qb', 'o')
        .write('a', 'o\n')
        .git('commit', '-qam', 'o')
        .git('checkout', '-q', 'main')
        .write('a', 'm\n')
        .git('commit', '-qam', 'm')
        .fails('merge', 'o'),
    [mv('a', 'z'), mv('-n', 'a', 'z'), mv('-f', 'a', 'b'), mv('a', 'b'), mv('-f', 'b', 'a')],
  ],
  'mv where the index has what the disk has not': [
    (r) => r.write('z/c', 'z\n').write('y', 'y\n').git('add', 'z', 'y').rm('z').rm('y'),
    [mv('a', 'z')],
  ],
  'mv of a directory that git does not have': [
    (r) => r.write('ud/x', 'x\n').mkdir('empty'),
    [mv('ud', 'z'), mv('empty', 'z')],
  ],
  'mv: refusals': [
    (r) => r.mkdir('e/a'),
    [
      mv('-f', 'a', 'e'),
      mv('d', 'd/x'),
      mv('d', 'd'),
      mv('a', 'no/'),
      mv('a', 'b/'),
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
      ['clone', '--re', 'x'],
      ['clone', '--depth'],
      ['clone', '--depth', '0', 'http://localhost:1/a'],
      ['clone', '--depth=-1', 'http://localhost:1/a'],
      ['clone', '-q', '--depth=1junk', 'http://localhost:1/a', 'n'],
      ['clone', '-q', '--', 'http://localhost:1/a', 'd'],
    ],
  ],
  '-C goes where the system goes': [
    (r) => r.link('d/e', 'link').write('d/f', '').git('add', 'd/f'),
    [
      ['-C', 'link/..', 'mv', 'a', 'z'],
      ['-C', 'link/..', 'mv', '-v', 'f', 'z'],
      ['-C', 'nope/..', 'tag'],
      ['-C', 'a/..', 'tag'],
      ['-C', 'a/', 'tag'],
    ],
  ],
  'the version takes no other option': [
    same,
    [
      ['--version', '--no-pager'],
      ['--version', '-C', 'nope'],
      ['version', '--bogus'],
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

/** git 2.53 opens a refused ref with `cannot update ref '<ref>': `, 2.56 does not. */
const refusedRef = (side: Awaited<ReturnType<typeof session>>['git']) => ({
  ...side,
  said: side.said.map((said) => {
    const { err, ...rest } = said as { err: string };
    return { ...rest, err: err.replace(/cannot update ref '[^']*': /, '') };
  }),
});

describe('beside git', () => {
  for (const [name, [setup, lines, cwd]] of Object.entries(ROWS)) {
    it(name, async () => {
      const { git, rifty } = await session(setup, lines, cwd, {
        TZ: 'UTC',
        GIT_COMMITTER_DATE: '1600000000',
      });
      expect(refusedRef(rifty)).toEqual(refusedRef(git));
    });
  }
});

it('mv to where no directory is', async () => {
  const { git, rifty } = await session(same, [mv('a', 'no/b'), mv('a', 'b/c')]);
  const errors = (side: typeof git) => side.said.map((said) => (said as { err: string }).err);
  expect(errors(rifty)).toEqual([
    "fatal: renaming 'a' failed: No such file or directory\n",
    "fatal: renaming 'a' failed: Not a directory\n",
  ]);
  // Newer gits say it in other words.
  const wordless = (side: typeof git) => ({
    ...side,
    said: side.said.map((said) => ({ ...(said as object), err: '' })),
  });
  expect(wordless(rifty)).toEqual(wordless(git));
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
  await shell.run('echo f > sub; git add sub; rm sub; mkdir -p sub/.git');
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
    'mv sub x': 'git.mv.submodule',
    'mv --sparse a x': 'git.mv.sparse',
    'clone --branch= http://localhost:1/r x': 'git.clone.branch',
    'clone --bare http://localhost:1/r x': 'git.clone.bare',
    'clone --config=remote.o.url=http://u:secret@h/r http://localhost:1/r x': 'git.clone.config',
    'clone -cremote.o.url=http://u:secret@h/r http://localhost:1/r x': 'git.clone.config',
    '--config-env=a.b=secret status': 'git.config-env',
    '-c a.b=1 status': 'git.c.a.b',
    '--git-dir=.git status': 'git.git-dir',
    '-p status': 'git.p',
  })) {
    const run = await shell.run(`git ${line}`);
    expect([line, run.exitCode, run.stdout], run.stderr).toEqual([line, 128, '']);
    expect(run.stderr).not.toContain('secret');
    expect(run.stderr).toMatch(
      new RegExp(`Not implemented: ${name.replaceAll('.', '\\.')}(?![\\w-])`),
    );
  }
  await shell.run('git config tag.gpgSign true');
  expect(await shell.run('git tag -m x v')).toMatchObject({
    exitCode: 128,
    stderr: expect.stringContaining('Not implemented: git.tag.gpgSign'),
  });
  await shell.run('git config tag.gpgSign false; git config tag.forceSignAnnotated true');
  expect(await shell.run('git tag -m x v')).toMatchObject({
    exitCode: 128,
    stderr: expect.stringContaining('Not implemented: git.tag.forceSignAnnotated'),
  });
  expect((await shell.run('git tag; git status --short')).stdout).toBe('noted\nAD sub\n?? un\n');
});

it('a hook runs git with the index git names to it', async () => {
  for (const cwd of ['', 'd']) {
    const { git, rifty } = await session(
      (r) => r.write('a', '3\n').write('d/c', '4\n'),
      [['add', '.'], mv('c', 'k')].slice(0, cwd ? 2 : 1),
      cwd,
      { GIT_INDEX_FILE: '.git/index' },
    );
    expect(rifty).toEqual(git);
  }
  installMemoryFs();
  load(base, '/r');
  const env = { ...ENV, GIT_INDEX_FILE: '/r/.git/index' };
  const whole = await new Shell({ cwd: '/r/d', env }).run('git mv c k');
  expect([whole.exitCode, whole.stderr]).toEqual([0, '']);
  save('/r', join(root, 'whole'));
  expect(native(join(root, 'whole'), ['ls-files', 'd']).out).toBe('d/k\n');
});

it('a repository the environment names is not passed over', async () => {
  installMemoryFs();
  load(base, '/r');
  const run = async (line: string, env: Record<string, string>, cwd = '/r') => {
    const { exitCode, stderr } = await new Shell({ cwd, env: { ...ENV, ...env } }).run(
      `git ${line}`,
    );
    return [exitCode, stderr];
  };
  expect(await run('init', {}, '/r/d')).toEqual([0, '']);
  for (const [name, value] of Object.entries({
    GIT_DIR: '../.git',
    GIT_WORK_TREE: '..',
    GIT_INDEX_FILE: '/tmp/index',
  })) {
    const [code, err] = await run('tag v', { [name]: value }, '/r/d');
    expect([code, err]).toEqual([128, expect.stringContaining(`Not implemented: git.${name}`)]);
  }
  // The one that git finds here anyway.
  const own = { GIT_DIR: '.git', GIT_WORK_TREE: '/r', GIT_INDEX_FILE: '.git/index' };
  expect(await run('tag v', own)).toEqual([0, '']);
  // The worktree would be `d/e`; no such way; the repository the link stands in is another.
  syncMirror().symlinkSync('/r/d/e', '/r/ld');
  for (const [cwd, value] of [
    ['/r/d/e', '../.git'],
    ['/r', 'nope/../.git'],
    ['/r', 'ld/../.git'],
  ] as const) {
    const [code, err] = await run('tag w', { GIT_DIR: value }, cwd);
    expect([code, err]).toEqual([128, expect.stringContaining('Not implemented: git.GIT_DIR')]);
  }
  const { stdout } = await new Shell({ cwd: '/r', env: ENV }).run('git tag; git -C d tag');
  expect(stdout).toBe('noted\nv\n');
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
  // A directory it made goes, one that was there stays.
  await shell.run('mkdir y');
  await shell.run('git clone -q http://localhost:1/a y');
  expect((await shell.run('ls')).stdout).toBe('y\n');
});

it.runIf(gitHttpBackendAvailable())('a clone of an empty repository is on main', async () => {
  const up = new Repo(join(root, 'empty'));
  up.mkdir('.').git('init', '-q', '-b', 'main');
  const { server, port } = await startGitServer(root);
  try {
    for (const [n, options] of [[], ['--depth', '1']].entries()) {
      const url = `http://localhost:${port}/empty/.git`;
      const host = join(root, `empty-host${n}`);
      const git = native(root, ['clone', '-q', ...options, `file://${up.dir}`, host]);
      installMemoryFs();
      const shell = new Shell({ cwd: '/', env: ENV });
      const run = await shell.run(`git clone -q ${options.join(' ')} ${url} r`);
      expect([run.exitCode, run.stdout, run.stderr]).toEqual([git.code, git.out, git.err]);
      const back = join(root, `empty-back${n}`);
      save('/r', back);
      const says = (dir: string) => [
        native(dir, ['status', '-sb']).out,
        native(dir, ['config', '--get-regexp', '^branch']).out,
      ];
      // With one branch git writes no `remote.origin.fetch` here.
      if (n === 0) expect(says(back)).toEqual(says(host));
      up.write('a', '1\n').git('add', '.').git('commit', '-qm', 'one').git('branch', 'side');
      up.git('checkout', '-q', 'side').git('commit', '-q', '--allow-empty', '-m', 's');
      up.git('checkout', '-q', 'main');
      await shell.run('echo mine > /r/a');
      new Repo(host).write('a', 'mine\n');
      const refused = native(host, ['pull', '-q']);
      expect(refused.code).toBe(1);
      expect(await shell.run('git -C r pull')).toMatchObject({ exitCode: 1, stderr: refused.err });
      await shell.run('rm /r/a');
      new Repo(host).rm('a');
      // The object of a tag is no commit for a branch.
      up.git('tag', '-m', 'x', 'noted');
      expect(native(host, ['pull', '-q', 'origin', 'noted']).code).toBe(128);
      expect((await shell.run('git -C r pull origin noted')).exitCode).toBe(128);
      expect((await shell.run('ls r; git -C r log')).stdout).toBe('');
      up.git('tag', '-d', 'noted');
      const pull = n === 0 ? 'pull' : 'pull origin main';
      expect(await shell.run(`git -C r ${pull}`)).toMatchObject({ exitCode: 0, stderr: '' });
      expect(native(host, ['pull', '-q']).code).toBe(0);
      const pulled = join(root, `empty-pulled${n}`);
      save('/r', pulled);
      const { config: _, ...is } = state(pulled);
      const { config: __, ...should } = state(host);
      if (n === 0) expect(is).toEqual(should);
      expect(is.refs.includes('side')).toBe(n === 0);
      up.rm('.git').git('init', '-q', '-b', 'main');
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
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

it.runIf(gitHttpBackendAvailable())('a clone that breaks off leaves nothing', async () => {
  const up = new Repo(join(root, 'breaks'));
  up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
  up.git('commit', '-qm', 'one').git('tag', 'v1');
  let left = 0;
  const { server, port } = await startGitServer(root, (env) =>
    left-- > 0
      ? gitHttpBackend(env)
      : { cgi: spawn('printf', ['Status: 404 Not Found\\r\\n\\r\\n']) },
  );
  try {
    for (left of [1, 2]) {
      installMemoryFs();
      const shell = new Shell({ cwd: '/', env: ENV });
      await shell.run('mkdir r');
      const run = await shell.run(`git clone -q --depth 1 http://localhost:${port}/breaks/.git r`);
      expect(run.exitCode).toBe(128);
      expect((await shell.run('ls -A r')).stdout).toBe('');
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it.runIf(gitHttpBackendAvailable()).each([
  ['no-pack', 's/....\\x01PACK.*//s'],
  ['half-a-pack', 's/....\\x01(PACK.{30}).*/0027\\x01$1/s'],
])('a clone is whole or leaves nothing: %s', async (name, cut) => {
  const up = new Repo(join(root, name));
  up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
  up.git('commit', '-qm', 'one').git('tag', '-am', 'x', 'noted').git('branch', 'side');
  let broken = 0;
  const { server, port } = await startGitServer(root, (env) =>
    env.REQUEST_METHOD === 'GET' || --broken !== 0
      ? gitHttpBackend(env)
      : { cgi: spawn('sh', ['-c', `git http-backend | perl -0777 -pe '${cut}'`], { env }) },
  );
  try {
    for (const options of ['--depth 1', '--single-branch', ''])
      for (const at of [1, 2, 3, 4]) {
        broken = at;
        installMemoryFs();
        const shell = new Shell({ cwd: '/', env: ENV });
        const url = `http://localhost:${port}/${name}/.git`;
        const { exitCode } = await shell.run(`git clone ${options} ${url} r`);
        const line = `${options} ${at}`;
        if (exitCode !== 0) expect((await shell.run('ls')).stdout, line).toBe('');
        else {
          const back = join(root, `${name}${line}`);
          save('/r', back);
          expect(native(back, ['fsck']), line).toMatchObject({ code: 0 });
          expect(native(back, ['tag']).out, line).toBe('noted\n');
        }
        if (at === 1) expect(exitCode, line).toBe(128);
        if (broken > 0) expect(exitCode, line).toBe(0);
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
    // No ref names that branch: `FETCH_HEAD` does.
    for (const line of [
      'tag picked FETCH_HEAD',
      'checkout -q -b side FETCH_HEAD',
      'checkout -q -b more',
    ]) {
      expect(native(host, line.split(' ')).code, line).toBe(0);
      expect((await run(`-C r ${line.replace(' -q', '')}`)).exitCode, line).toBe(0);
    }
    const [back, refs] = [join(root, 'one-side'), ['rev-parse', 'HEAD', 'picked', 'FETCH_HEAD']];
    save('/r', back);
    expect(native(back, refs)).toEqual(native(host, refs));
    up.git('checkout', '-q', 'side').git('commit', '-q', '--allow-empty', '-m', 'next');
    for (const [line, code] of [
      ['fetch origin side', 0],
      ['merge FETCH_HEAD', 0],
      ['fetch origin nope', 128],
      ['tag stale FETCH_HEAD', 128],
    ] as const) {
      expect(native(host, line.split(' ')).code, line).toBe(code);
      expect((await run(`-C r ${line}`)).exitCode, line).toBe(code);
    }
    const merged = join(root, 'one-merged');
    save('/r', merged);
    expect(native(merged, ['log', '--format=%H %s'])).toEqual(
      native(host, ['log', '--format=%H %s']),
    );
    expect(native(merged, ['tag']).out).toBe(native(host, ['tag']).out);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it.runIf(gitHttpBackendAvailable())('a pull of a tag', async () => {
  const up = new Repo(join(root, 'tags'));
  up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
  up.git('commit', '-qm', 'one').git('branch', 'first');
  up.write('a', '2\n')
    .git('commit', '-qam', 'two')
    .git('tag', 'light')
    .git('tag', '-am', 'x', 'noted');
  up.git('reset', '-q', '--hard', 'first');
  const { server, port } = await startGitServer(root);
  try {
    for (const [n, [line, own]] of (
      [
        ['pull -q origin light', false],
        ['pull -q origin noted', false],
        ['pull -q origin noted', true],
        ['fetch -q origin noted; merge -q FETCH_HEAD', true],
      ] as const
    ).entries()) {
      const [host, back] = [join(root, `tag-host${n}`), join(root, `tag-back${n}`)];
      native(root, ['clone', '-q', `file://${up.dir}`, host]);
      const git = new Repo(host).git('config', 'pull.rebase', 'false');
      installMemoryFs();
      const shell = new Shell({ cwd: '/', env: ENV });
      expect(await shell.run(`git clone http://localhost:${port}/tags/.git r`)).toMatchObject({
        exitCode: 0,
      });
      await shell.run('git -C r config pull.rebase false');
      if (own) {
        git.write('b', 'mine\n').git('add', 'b').git('commit', '-qm', 'mine');
        await shell.run('cd r; echo mine > b; git add b; git commit -m mine; cd ..');
      }
      for (const step of line.split('; ')) {
        git.git(...step.split(' '));
        const run = await shell.run(`git -C r ${step.replace(' -q', '')}`);
        expect(run, step).toMatchObject({ exitCode: 0, stderr: '' });
      }
      save('/r', back);
      const says = (dir: string) => [
        native(dir, ['log', '--format=%s %T']).out.replace(/ of \S+/, ''),
        state(dir).files,
        state(dir).status,
      ];
      expect(says(back), line).toEqual(says(host));
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it.runIf(gitHttpBackendAvailable())('FETCH_HEAD and its merge hold no password', async () => {
  const up = new Repo(join(root, 'login.git'));
  up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
  up.git('commit', '-qm', 'one').git('clone', '-q', '.', join(root, 'login-base'));
  up.write('a', '2\n').git('commit', '-qam', 'two').git('branch', 'side').git('tag', 'light');
  const { server, port } = await startGitServer(root);
  try {
    for (const [n, what] of ['side', 'HEAD', 'light', ''].entries()) {
      const [host, back] = [join(root, `login-host${n}`), join(root, `login-back${n}`)];
      native(root, ['clone', '-q', 'login-base', host]);
      new Repo(host).write('b', 'mine\n').git('add', 'b').git('commit', '-qm', 'mine');
      installMemoryFs();
      load(host, '/r');
      const shell = new Shell({ cwd: '/r', env: ENV });
      const end = 'login.git/.git';
      const asked = what === '' ? [] : [what];
      new Repo(host).git('fetch', '-q', `file://${root}/${end}`, ...asked);
      new Repo(host).git('merge', '-q', '--no-edit', 'FETCH_HEAD');
      const line = `git fetch http://user:p@ss@localhost:${port}/${end} ${what}`;
      const fetched = await shell.run(line.trim());
      expect(fetched).toMatchObject({ exitCode: 0, stdout: '', stderr: '' });
      expect(await shell.run('git merge FETCH_HEAD')).toMatchObject({ exitCode: 0 });
      save('/r', back);
      const says = (dir: string) =>
        [
          readFileSync(join(dir, '.git/FETCH_HEAD'), 'utf8'),
          native(dir, ['log', '-1', '--format=%s']).out,
        ].map((text) => text.replace(`file://${root}`, `http://localhost:${port}`));
      expect(says(back), what).toEqual(says(host));
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const TAKEN: Record<string, string[]> = {
  'the branch named, not what a branch of that name here follows': [
    'branch -m main side',
    'fetch -q origin side',
    'merge -q FETCH_HEAD',
  ],
  'what a branch without an upstream fetched is not for merge': [
    'checkout -q -b local',
    'fetch -q',
    'merge FETCH_HEAD',
    'pull -q',
    'pull -q origin',
  ],
  'a branch of the same name there is no upstream': ['checkout -q -b side', 'pull -q'],
  'another remote than the one the branch follows': [
    'remote add fork UP',
    'fetch -q fork',
    'merge FETCH_HEAD',
    'pull -q fork',
    'pull -q',
  ],
  'nothing is left of a fetch before one that failed': [
    'fetch -q origin side',
    'fetch -q origin nope',
    'merge FETCH_HEAD',
  ],
  'a clone pulls at once': ['pull -q'],
  'a branch taken from the server by its name follows it': ['switch -q side', 'pull -q'],
  'a branch without an upstream pulls the one it names': [
    'checkout -q -b local',
    'pull -q origin main',
  ],
  'into a new repository, by hand': ['fetch -q', 'pull -q origin main'],
  'one branch cloned, a branch without an upstream': ['checkout -q -b side', 'pull -q'],
  'one branch cloned, a branch that follows another': [
    'checkout -q -b side',
    'config branch.side.remote origin',
    'config branch.side.merge refs/heads/side',
    'fetch -q',
    'merge -q FETCH_HEAD',
  ],
  'into a new repository of one branch, its remote not origin': [
    'config remote.up.fetch +refs/heads/main:refs/remotes/up/main',
    // Else git makes `up/HEAD` too: docs/backlog/shell/git-fetch-other-forms.md.
    'config remote.up.followRemoteHEAD never',
    'config branch.main.remote up',
    'config branch.main.merge refs/heads/main',
    'fetch -q',
    'merge -q FETCH_HEAD',
  ],
  'a branch to merge, and no remote it is of': [
    'checkout -q -b local',
    'config branch.local.merge refs/heads/side',
    'fetch -q',
    'merge FETCH_HEAD',
    'pull -q',
  ],
  'one branch cloned, a branch to merge and no remote it is of': [
    'checkout -q -b local',
    'config branch.local.merge refs/heads/side',
    'pull -q',
  ],
  'a directory of branches gone there, a branch in its place': ['fetch -q -p'],
  'one branch asked for with --prune': ['fetch -q -p origin side'],
  'an address asked with --prune': ['fetch -q -p UP side'],
  'all asked with --prune': ['fetch -q -p'],
  'an address, no branch named': ['fetch -q UP', 'merge -q FETCH_HEAD'],
  'an address pulled': ['pull -q UP side'],
  'into a new repository without a remote': ['remote remove origin', 'pull -q UP'],
  'followed branch gone there': ['fetch -q'],
  'followed branch gone there, --prune': ['fetch -q -p'],
  'followed branch gone there, pulled': ['pull -q'],
  'one branch cloned, the followed one gone there': ['fetch -q -p'],
  'one branch cloned, the followed one gone there, pulled': ['pull -q'],
  'one branch cloned, the current one follows another remote': [
    'remote add fork UP',
    'checkout -b own',
    'config branch.own.remote fork',
    'config branch.own.merge refs/heads/side',
    'pull -q origin',
  ],
  'tags: --prune --prune-tags': ['tag local', 'fetch -q -p --prune-tags'],
  'tags: --prune --prune-tags, by address': ['tag local', 'fetch -q -p --prune-tags UP'],
  'tags: --prune --prune-tags beside a branch': [
    'tag local',
    'fetch -q -p --prune-tags origin side',
  ],
  'tags: a directory of them gone, --prune-tags': ['tag deep/1', 'fetch -q -p --prune-tags'],
  'tags: the branch cloned gone there, --prune --prune-tags': [
    'config remote.origin.fetch +refs/heads/gone:refs/remotes/origin/gone',
    'tag local',
    'fetch -q -p --prune-tags',
  ],
  'tags: --prune-tags alone': ['tag local', 'fetch -q --prune-tags'],
  'into a new repository, its only remote not origin': ['fetch -q'],
  'the current branch is where a fetch puts one': [
    'commit -q --allow-empty -m mine',
    'config remote.origin.fetch +refs/heads/*:refs/heads/*',
    'fetch -q',
    'fetch -q origin',
    'fetch -q -p origin main',
    'fetch -q origin side',
  ],
  'the current branch is where a fetch puts another one': [
    'config remote.origin.fetch refs/heads/side:refs/heads/main',
    'fetch -q',
  ],
  'the current branch, by its full name, is where a fetch puts one': [
    'config remote.origin.fetch +refs/heads/*:refs/heads/*',
    'fetch -q origin refs/heads/main',
  ],
  'into a branch without a commit': [
    'fetch -q',
    'pull -q',
    'fetch -q origin side',
    'merge FETCH_HEAD',
  ],
};
describe.runIf(gitHttpBackendAvailable())('what fetch leaves for merge and pull', () => {
  it.each(Object.entries(TAKEN))('%s', async (name, lines) => {
    const at = `taken${Object.keys(TAKEN).indexOf(name)}`;
    const up = new Repo(join(root, at));
    up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
    up.git('commit', '-qm', 'one').git('branch', 'side').git('branch', 'gone');
    const tags = name.startsWith('tags');
    const moved = name.startsWith('a directory of branches');
    if (moved) up.git('branch', 'dir/x');
    if (tags) up.git('tag', 'kept').git('tag', 'dropped');
    const { server, port } = await startGitServer(root);
    try {
      const [host, back] = [join(root, `${at}-host`), join(root, `${at}-back`)];
      const [file, http] = [`file://${root}/${at}/.git`, `http://localhost:${port}/${at}/.git`];
      installMemoryFs();
      syncMirror().mkdirSync('/r', { recursive: true });
      const shell = new Shell({ cwd: '/r', env: ENV });
      // Each makes its own: what rifty's `clone` and `remote add` write is what `pull` goes by.
      const start = name.startsWith('into')
        ? ['init -q -b main', `remote add ${name.endsWith('not origin') ? 'up' : 'origin'} UP`]
        : [`clone -q ${name.startsWith('one') ? '--single-branch ' : ''}UP .`];
      if (name.includes('gone there')) {
        start.push('checkout -b gone', 'config branch.gone.remote origin');
        start.push('config branch.gone.merge refs/heads/gone');
      }
      mkdirSync(host);
      for (const line of start) {
        new Repo(host).git(...line.replace('UP', file).split(' '));
        const run = await shell.run(`git ${line.replace(' -b main', '').replace('UP', http)}`);
        expect(run.exitCode, `${line}: ${run.stderr}`).toBe(0);
      }
      new Repo(host).git('config', 'pull.rebase', 'false');
      up.git('checkout', '-q', 'side')
        .write('s', 's\n')
        .git('add', '.')
        .git('commit', '-qm', 'side')
        .git('branch', '-D', 'gone');
      up.git('checkout', '-q', 'main').write('a', '2\n').git('commit', '-qam', 'two');
      if (moved) up.git('branch', '-D', 'dir/x').git('branch', 'dir');
      if (tags) up.git('tag', '-d', 'dropped').git('tag', 'new').git('tag', 'deep');
      for (const line of lines) {
        const git = native(host, line.replace('UP', file).split(' '));
        const run = await shell.run(`git ${line.replace(' -q', '').replace('UP', http)}`);
        expect(run.exitCode, `${line}: ${run.stderr}`).toBe(git.code);
        if (/^(pull|merge)/.test(line)) expect(run.stderr, line).toBe(git.err);
      }
      save('/r', back);
      const { refs, index, status, files } = state(back);
      const is = state(host);
      expect({ refs, index, status, files }).toEqual({
        ...{ refs: is.refs, index: is.index, status: is.status, files: is.files },
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

/** `here` in rifty, `there` on the server; then `asks`. `main` and `side` have 300 KB each. */
const BROUGHT: Record<string, { here: string[]; there?: string[]; asks: string }> = {
  'one branch, HEAD detached': {
    here: ['git clone UP .', 'git checkout --detach'],
    there: ['checkout -q side', 'commit -q --allow-empty -m new'],
    asks: 'git fetch origin side',
  },
  'a branch that is behind': {
    here: ['git clone UP .', 'git checkout -b x HEAD~1'],
    there: ['commit -q --allow-empty -m new'],
    asks: 'git pull origin main',
  },
  'one branch cloned, another followed': {
    here: [
      'git clone --single-branch UP .',
      'git checkout -b side',
      'git config branch.side.remote origin',
      'git config branch.side.merge refs/heads/side',
      'git pull --no-rebase',
    ],
    there: ['checkout -q side', 'commit -q --allow-empty -m new'],
    asks: 'git fetch',
  },
  'this branch merged on the server': {
    here: ['git clone UP .', 'git checkout side'],
    there: ['merge -q --no-ff --no-edit side'],
    asks: 'git fetch origin main',
  },
  'a branch on top of this one': {
    here: ['git clone UP .', 'git checkout side'],
    there: ['checkout -q -b stack side', 'commit -q --allow-empty -m new'],
    asks: 'git fetch origin stack',
  },
  'another remote, a commit only here': {
    here: ['git clone UP .', 'echo x > n', 'git add n', 'git commit -m n', 'git remote add up UP'],
    there: ['commit -q --allow-empty -m new'],
    asks: 'git fetch up main',
  },
  'no clone, a commit only here': {
    here: [
      ...['git init', 'git remote add origin UP', 'git pull origin main'],
      ...['echo x > n', 'git add n', 'git commit -m n'],
    ],
    there: ['checkout -q -b stack', 'commit -q --allow-empty -m new'],
    asks: 'git fetch origin stack',
  },
  'asked before, held by no ref': {
    here: ['git clone --single-branch UP .', 'git fetch UP side'],
    asks: 'git fetch UP side',
  },
  'a fork that is behind': { here: ['git clone UP .'], asks: 'git fetch FORK main' },
};
it.runIf(gitHttpBackendAvailable()).each(Object.entries(BROUGHT))(
  'a fetch brings only what is new: %s',
  async (name, { here, there = [], asks }) => {
    const at = `big${Object.keys(BROUGHT).indexOf(name)}`;
    const up = new Repo(join(root, at));
    const big = () => randomBytes(300_000).toString('base64');
    up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
    up.git('commit', '-qm', 'one').write('big', big()).git('add', '.').git('commit', '-qm', 'big');
    up.git('checkout', '-q', '-b', 'side').write('side', big()).git('add', '.');
    up.git('commit', '-qm', 'side').git('checkout', '-q', 'main');
    up.git('clone', '-q', '--bare', '.', `../${at}-fork`);
    up.git('commit', '-q', '--allow-empty', '-m', 'after the fork');
    let sent = 0;
    const { server, port } = await startGitServer(root, (env) => {
      const launched = gitHttpBackend(env);
      launched.cgi.stdout?.on('data', (chunk: Uint8Array) => {
        sent += chunk.byteLength;
      });
      return launched;
    });
    try {
      installMemoryFs();
      syncMirror().mkdirSync('/r', { recursive: true });
      const shell = new Shell({ cwd: '/r', env: ENV });
      const run = async (line: string) => {
        const url = `http://localhost:${port}/${at}`;
        const asked = line.replace('UP', `${url}/.git`).replace('FORK', `${url}-fork`);
        const { exitCode, stderr } = await shell.run(asked);
        expect(exitCode, `${line}: ${stderr}`).toBe(0);
      };
      for (const line of here) await run(line);
      for (const line of there) up.git(...line.split(' '));
      sent = 0;
      await run(asks);
      expect(sent).toBeLessThan(100_000);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

// Before the pack's first object, and in the middle of it.
it.runIf(gitHttpBackendAvailable()).each([600, 2000])(
  'a fetch that breaks off after %i bytes leaves the history whole',
  async (bytes) => {
    const up = new Repo(join(root, `deep${bytes}`));
    up.mkdir('.').git('init', '-q', '-b', 'main');
    const commit = (name: string) =>
      up.write('a', randomBytes(3000).toString('hex')).git('add', '.').git('commit', '-qm', name);
    for (const name of ['1', '2', '3', '4', '5', '6']) commit(name);
    let whole = true;
    const { server, port } = await startGitServer(root, (env) =>
      whole || env.REQUEST_METHOD === 'GET'
        ? gitHttpBackend(env)
        : { cgi: spawn('sh', ['-c', `git http-backend | head -c ${bytes}`], { env }) },
    );
    try {
      const [host, back] = [join(root, `host${bytes}`), join(root, `back${bytes}`)];
      installMemoryFs();
      const shell = new Shell({ cwd: '/', env: ENV });
      expect(
        (await shell.run(`git clone --depth 1 http://localhost:${port}/deep${bytes}/.git r`))
          .exitCode,
      ).toBe(0);
      up.git('clone', '-q', '--depth', '1', `file://${root}/deep${bytes}/.git`, host);
      commit('7');
      whole = false;
      expect((await shell.run('cd r; git fetch')).exitCode).toBe(128);
      expect((await shell.run('git fetch --depth 4')).exitCode).toBe(128);
      expect((await shell.run('git fetch --deepen=3')).exitCode).toBe(128);
      expect((await shell.run('git log --format=%s')).stdout).toBe('6\n');
      whole = true;
      expect((await shell.run('git fetch --depth 4')).exitCode).toBe(0);
      new Repo(host).git('fetch', '-q', '--depth', '4');
      save('/r', back);
      expect(native(back, ['fsck', '--connectivity-only'])).toMatchObject({ code: 0 });
      const shallow = (dir: string) => readFileSync(join(dir, '.git/shallow'), 'utf8');
      expect(shallow(back)).toBe(shallow(host));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it.runIf(gitHttpBackendAvailable())('a fetch without its pack moves no branch', async () => {
  const up = new Repo(join(root, 'nopack'));
  up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
  up.git('commit', '-qm', 'one').git('branch', 'old');
  let whole = true;
  const { server, port } = await startGitServer(root, (env) =>
    whole || env.REQUEST_METHOD === 'GET'
      ? gitHttpBackend(env)
      : {
          cgi: spawn('sh', ['-c', "git http-backend | perl -0777 -pe 's/....\\x01PACK.*//s'"], {
            env,
          }),
        },
  );
  try {
    installMemoryFs();
    const shell = new Shell({ cwd: '/', env: ENV });
    const run = (line: string) => shell.run(line);
    expect((await run(`git clone http://localhost:${port}/nopack/.git r; cd r`)).exitCode).toBe(0);
    save('/r', join(root, 'nopack-0'));
    const before = state(join(root, 'nopack-0')).refs;
    up.git('checkout', '-q', '-b', 'other').write('a', '2\n').git('commit', '-qam', 'two');
    up.git('tag', 'v2');
    whole = false;
    for (const [n, line] of ['git fetch', 'git fetch --tags', 'git fetch origin other'].entries()) {
      expect((await run(line)).exitCode, line).toBe(128);
      const back = join(root, `nopack-${n + 1}`);
      save('/r', back);
      expect(state(back).refs, line).toBe(before);
      expect(native(back, ['fsck']).code, line).toBe(0);
    }
    whole = true;
    expect((await run('git fetch; git rev-parse origin/other')).stdout).toBe(
      native(up.dir, ['rev-parse', 'other']).out,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it.runIf(gitHttpBackendAvailable())('a fetch into the current branch is refused', async () => {
  const up = new Repo(join(root, 'intohead'));
  up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
  up.git('commit', '-qm', 'one');
  const { server, port } = await startGitServer(root);
  try {
    installMemoryFs();
    const shell = new Shell({ cwd: '/', env: ENV });
    await shell.run(`git clone http://localhost:${port}/intohead/.git r; cd r`);
    const host = join(root, 'intohead-host');
    native(root, ['clone', '-q', `file://${up.dir}`, host]);
    up.write('a', '2\n').git('commit', '-qam', 'two');
    const mine = 'git commit --allow-empty -m mine; git rev-parse HEAD';
    const tip = (await shell.run(mine)).stdout.trim().split('\n').at(-1);
    const own = '+refs/heads/*:refs/heads/*';
    // git takes each line, isomorphic-git the last one.
    for (const add of ['', '--add ']) {
      if (add) {
        await shell.run('echo "[remote \\"origin\\"]" >> .git/config');
        await shell.run('echo "fetch = +refs/heads/*:refs/remotes/origin/*" >> .git/config');
        new Repo(host).git('config', '--add', 'remote.origin.fetch', '+refs/heads/*:refs/x/*');
      } else {
        await shell.run(`git config remote.origin.fetch '${own}'`);
        new Repo(host).git('config', 'remote.origin.fetch', own);
      }
      const [run, git] = [await shell.run('git fetch'), native(host, ['fetch'])];
      expect(run.exitCode).toBe(git.code);
      expect(run.stderr).toBe(git.err.replace(host, '/r'));
      // git moves the files too; here they would stay, and the next commit take the new ones back.
      const pull = await shell.run('git pull');
      expect(pull.exitCode).toBe(128);
      expect(pull.stderr).toContain('git.pull.into-current-branch');
      expect((await shell.run('git rev-parse HEAD; cat a')).stdout).toBe(`${tip}\n1\n`);
    }
    // Where HEAD is not, it goes on.
    new Repo(host).git('config', '--unset-all', 'remote.origin.fetch');
    await shell.run('git remote remove origin');
    await shell.run(`git remote add origin http://localhost:${port}/intohead/.git`);
    const set = `config remote.origin.fetch ${own}`;
    for (const line of [set, 'checkout --detach', 'fetch', 'checkout -b own', 'fetch']) {
      const run = await shell.run(`git ${line}`);
      expect(run.exitCode, `${line}: ${run.stderr}`).toBe(native(host, line.split(' ')).code);
    }
    const there = native(up.dir, ['rev-parse', 'main']).out;
    expect(native(host, ['rev-parse', 'main']).out).toBe(there);
    expect((await shell.run('git rev-parse main')).stdout).toBe(there);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it.runIf(gitHttpBackendAvailable())('pull knows no --prune-tags', async () => {
  const up = new Repo(join(root, 'pulltags'));
  up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
  up.git('commit', '-qm', 'one');
  const { server, port } = await startGitServer(root);
  try {
    installMemoryFs();
    const shell = new Shell({ cwd: '/', env: ENV });
    await shell.run(`git clone http://localhost:${port}/pulltags/.git r; cd r; git tag local`);
    up.write('a', '2\n').git('commit', '-qam', 'two');
    const host = join(root, 'pulltags-host');
    native(root, ['clone', '-q', `file://${up.dir}`, host]);
    const [run, git] = [
      await shell.run('git pull -p --prune-tags'),
      native(host, ['pull', '-p', '--prune-tags']),
    ];
    expect(run.exitCode).toBe(git.code);
    expect(run.stderr.split('\n').slice(0, 2)).toEqual(git.err.split('\n').slice(0, 2));
    expect((await shell.run('git tag; cat a')).stdout).toBe('local\n1\n');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
