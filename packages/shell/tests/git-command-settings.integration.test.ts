import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, base, load, native, session } from './_host-git.ts';

beforeAll(() => {
  new Repo(base)
    .mkdir('.')
    .git('init', '-q', '-b', 'main')
    .git('config', 'user.name', 'Local')
    .git('config', 'user.email', 'local@example.invalid')
    .write('a.js', 'one\n')
    .write('old.js', 'rename\n')
    .write('remove.js', 'gone\n')
    .git('add', '.')
    .git('commit', '-qm', 'base');
});

it('command settings reach both the hook and its own git, never the next command or the file', async () => {
  const { git, rifty } = await session(
    (r) =>
      r
        .write(
          'checks/pre-commit',
          `#!/bin/sh
echo "$GIT_CONFIG_PARAMETERS"
git config user.name
git -c user.name=Nested config user.name
git config user.email
git config core.quotePath
`,
        )
        .chmod('checks/pre-commit', 0o755)
        .write('a.js', 'two\n')
        .git('add', '.'),
    [
      [
        '-c',
        'core.hooksPath=checks',
        '-c',
        'user.name=first',
        '-c',
        "User.Name=O'Neil! Two",
        '-c',
        'user.email=temp@example.invalid',
        '-c',
        'core.quotePath',
        '-c',
        'core.abbrev=40',
        'commit',
        '-m',
        'two',
      ],
      ['log', '-1', '--format=%an %ae %cn %ce'],
      ['config', 'user.name'],
      ['config', 'user.email'],
      ['config', 'core.hooksPath'],
      ['-c', 'user.name=temporary', 'config', 'user.name', 'written'],
      ['config', 'user.name'],
    ],
    '',
    {
      GIT_AUTHOR_NAME: undefined,
      GIT_AUTHOR_EMAIL: undefined,
      GIT_COMMITTER_NAME: undefined,
      GIT_COMMITTER_EMAIL: undefined,
    },
  );
  expect(rifty).toEqual(git);
});

it('environment settings precede -c, also for log, ignore and status', async () => {
  const { git, rifty } = await session(
    (r) => r.write('untracked', 'x').write('.gitignore', 'UNTRACKED\n'),
    [
      ['config', 'user.name'],
      ['config', 'user.email'],
      ['-c', 'user.name=last', 'config', 'user.name'],
      ['-c', 'log.abbrevCommit', '-c', 'log.date=short', 'log', '-1'],
      ['-c', 'format.pretty=oneline', '-c', 'core.abbrev=11', 'log', '-1', '--abbrev-commit'],
      ['-c', 'core.ignorecase', 'status', '--porcelain'],
      ['-c', 'status.showUntrackedFiles=no', 'status', '--porcelain'],
      ['-c', 'core.abbrev=11', 'rev-parse', '--short', 'HEAD'],
      ['-c', 'remote.Origin.url=abc', 'remote', '-v'],
    ],
    '',
    {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_VALUE_0: 'count',
      GIT_CONFIG_KEY_1: 'user.email',
      GIT_CONFIG_VALUE_1: 'count@example.invalid',
      GIT_CONFIG_PARAMETERS: "'user.name=old format' 'user.name'='param'",
    },
  );
  expect(rifty).toEqual(git);
});

it('settings which select the behaviour already in force', async () => {
  const { git, rifty } = await session(
    () => {},
    ['color.ui=false', 'core.pager=cat', 'gc.auto=0', 'commit.gpgsign=false'].flatMap((setting) => [
      ['-c', setting, 'config', setting.split('=')[0]!],
      ['-c', setting, 'log', '-1'],
      ['-c', setting, 'commit', '--allow-empty', '-m', 'empty'],
    ]),
  );
  expect(rifty).toEqual(git);
});

it('refuses unimplemented settings by key before writing, including submodule.recurse', async () => {
  installMemoryFs();
  load(base, '/r');
  const sh = new Shell({ cwd: '/r', env: ENV });
  for (const setting of [
    'submodule.recurse=false',
    'submodule.recurse',
    'commit.gpgsign=true',
    'color.ui=always',
    'core.pager=less',
    'gc.auto=1',
    'example.key=secret',
  ]) {
    const run = await sh.run(`git -c ${setting} commit --allow-empty -m no`);
    expect([run.exitCode, run.stderr]).toEqual([
      128,
      `Not implemented: git.c.${setting.split('=')[0]}\n`,
    ]);
  }
  expect((await sh.run('git log -1 --format=%s')).stdout).toBe('base\n');
});

it('build information states only what is true here', async () => {
  installMemoryFs();
  const sh = new Shell({ cwd: '/', env: ENV });
  for (const arg of ['version', '--version']) {
    const run = await sh.run(`git ${arg} --build-options`);
    expect(run.exitCode).toBe(0);
    const fields = native(base, [arg, '--build-options']).out.split('\n');
    expect(run.stdout.trim().split('\n')).toEqual([
      'git version 2.53.0',
      'default-ref-format: files',
      'default-hash: sha1',
    ]);
    for (const line of run.stdout.trim().split('\n').slice(1))
      if (fields.some((f) => f.startsWith(`${line.split(':')[0]}:`)))
        expect(fields).toContain(line);
  }
});

const names = (...opts: string[]) => ['diff', '--cached', '--name-status', ...opts];
it('filter and NUL delimiters after rename detection, including paths with tabs and newlines', async () => {
  const { git, rifty } = await session(
    (r) =>
      r
        .move('old.js', 'new name.js')
        .rm('remove.js')
        .write('a.js', 'two\n')
        .write('tab\tnew\n.js', 'added')
        .git('add', '-A')
        .write('untracked.js', 'u'),
    [
      ['diff', '--cached', '--name-only', '--diff-filter=ACM'],
      ['diff', '--staged', '--name-only', '-z', '--diff-filter', 'ACMR'],
      ...['ACM', 'ACMR', 'R', 'a', 'ad', 'M*', 'C*', '*', 'Am', 'aM', 'q', ''].map((f) =>
        names('-z', `--diff-filter=${f}`),
      ),
      names(),
      names('--diff-filter=M', '--diff-filter=A'),
      names('--', 'new name.js'),
    ],
  );
  expect(rifty).toEqual(git);
});

it('similar moves, a mode change and a file replaced by a link', async () => {
  const rows = 'a\nb\nc\nd\n';
  const { git, rifty } = await session(
    (r) =>
      r
        .write('old.js', rows)
        .git('add', '.')
        .git('commit', '-qm', 'lines')
        .rm('old.js')
        .write('moved.js', 'a\nb\nc\ne\n')
        .chmod('a.js', 0o755)
        .rm('remove.js')
        .link('a.js', 'remove.js')
        .git('add', '-A'),
    [names(), names('--diff-filter=R'), names('--diff-filter=ACM'), names('--diff-filter=T', '-z')],
  );
  expect(rifty).toEqual(git);
});

it('invalid settings stop a commit before it writes', async () => {
  const { git, rifty } = await session(() => {}, [
    ...[
      'core.abbrev=3',
      'core.abbrev=bad',
      'user.name',
      'core.hooksPath',
      'core.filemode=nope',
      'core.quotePath=nope',
      'oops',
      'user.0=value',
    ].map((s) => ['-c', s, 'commit', '--allow-empty', '-m', 'stop']),
    ['-c', 'core.abbrev=010', 'rev-parse', '--short', 'HEAD'],
  ]);
  expect(rifty).toEqual(git);
});

it('command scope alone answers config outside a repository', async () => {
  installMemoryFs();
  const shell = new Shell({ cwd: '/', env: ENV });
  const run = await shell.run('git -c user.name=Example config --get user.name');
  expect([run.exitCode, run.stdout, run.stderr]).toEqual([0, 'Example\n', '']);
});

it('names and scores of edited, binary, unterminated and identical moves', async () => {
  const { git, rifty } = await session(
    (r) => {
      const rows = [
        [`${'x'.repeat(64)}a`, `${'x'.repeat(64)}b`],
        ['abc\0\ndef\n', 'abc\0\nDEf\n'],
        ['line\r\nother\r\n', 'line\nother\n'],
        ['s\n'.repeat(50), 's\n'.repeat(29) + 't\n'.repeat(21)],
        ['12345\nabcdef', '12345\nAbcdef'],
        ['a\n'.repeat(10), 'a\n'.repeat(8) + 'b\n'.repeat(2)],
        ['', ''],
      ] as const;
      for (const [i, [a]] of rows.entries()) r.write(`src/${i}`, a);
      r.git('add', '.').git('commit', '-qm', 'before');
      for (const [i, [, b]] of rows.entries()) r.write(`dst/${i}`, b);
      r.rm('src')
        .write('third', `${'a\n'.repeat(9)}c\n`)
        .git('add', '-A');
    },
    [
      names(),
      names('--diff-filter=R', '-z'),
      names('--diff-filter=acdmrtuxb'),
      names('--diff-filter=Aa'),
    ],
  );
  expect(rifty).toEqual(git);
});

it('rename settings and competing sources, before applying the filter', async () => {
  const { git, rifty } = await session(
    (r) => {
      for (let i = 0; i < 5; i++) r.write(`src-${i}`, `a\nb\nc\n${i}\n`);
      r.git('add', '.').git('commit', '-qm', 'before');
      for (let i = 0; i < 5; i++) r.rm(`src-${i}`).write(`dst-${i}`, 'a\nb\nc\nnew\n');
      r.git('add', '-A');
    },
    [
      names(),
      ['-c', 'diff.renames=false', ...names('--diff-filter=A')],
      ['-c', 'diff.renameLimit=1', ...names()],
      ['-c', 'diff.renameLimit=0', ...names()],
      names('--diff-filter=R'),
    ],
  );
  expect(rifty).toEqual(git);
});
