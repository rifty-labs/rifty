import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, base, load, native, root, session } from './_host-git.ts';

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

it('-c names the author of a stash', async () => {
  const { git, rifty } = await session(
    (r) => r.write('a.js', 'two\n'),
    [
      ['-c', 'user.name=Two', '-c', 'user.email=two@example.invalid', 'stash', '-q'],
      ['log', '-1', '--format=%an %ae %cn %ce', 'refs/stash'],
      ['-c', 'user.name=Three', 'stash', 'pop', '-q'],
    ],
    '',
    {
      GIT_AUTHOR_NAME: undefined,
      GIT_AUTHOR_EMAIL: undefined,
      GIT_COMMITTER_NAME: undefined,
      GIT_COMMITTER_EMAIL: undefined,
    },
  );
  expect(git.said[1]).toMatchObject({
    out: 'Two two@example.invalid Two two@example.invalid\n',
  });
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
      ['-c', 'core.abbrev=11', 'log', '-1', '--oneline'],
      ['-c', 'core.abbrev=11', 'rev-parse', '--short', 'HEAD'],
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
    [
      'color.ui=false',
      'color.ui=never',
      'color.ui=auto',
      'core.pager=cat',
      'core.pager=',
      'gc.auto=0',
      'commit.gpgsign=false',
      'tag.gpgsign=no',
      'safe.directory=*',
      'core.fsmonitor=false',
      'core.longpaths=true',
      'core.filemode',
      'core.ignorecase=false',
      'credential.helper=',
    ].flatMap((setting) => [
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
    'core.fsmonitor',
    'core.autocrlf=true',
    'core.autocrlf=input',
    'branch.autosetupmerge=always',
    'format.pretty=oneline',
    'author.name=other',
    'committer.name=other',
    'commit.cleanup=whitespace',
    'status.showuntrackedfiles=no',
    'extensions.worktreeconfig=true',
    'core.filemode=false',
    'core.ignorecase=true',
    'credential.helper=store',
    'protocol.version=2',
    'tag.gpgsign',
    'remote.origin.url=other',
    'remote.origin.fetch=other',
    'branch.main.merge=other',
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

it('settings with one reading of their own: the advice of checkout, the first branch, log.decorate', async () => {
  const quiet = ['-c', 'advice.detachedHead=false', 'checkout'];
  const { git, rifty } = await session(
    (r) => r.git('commit', '--allow-empty', '-qm', 'two'),
    [
      [...quiet, 'HEAD~1'],
      ['-c', 'advice.detachedHead=true', 'checkout', 'HEAD'],
      [...quiet, 'HEAD'],
      ['-c', 'advice.detachedHead=nope', 'checkout', 'main'],
      ['-c', 'log.decorate', 'log', '-1', '--oneline'],
      ...['trunk', 'bad..name', ''].map((name) => [
        '-c',
        `init.defaultBranch=${name}`,
        'init',
        '-q',
        `new${name}`,
      ]),
      ['-c', 'init.defaultBranch=trunk', 'init', '-q', '-b', 'given', 'given'],
      ['-C', 'newtrunk', 'branch', '--show-current'],
      ['-C', 'given', 'branch', '--show-current'],
    ],
  );
  expect(rifty.said).toEqual(git.said);
});

it('a change of mode alone, of text and of binary, and beside an edit', async () => {
  const { git, rifty } = await session(
    (r) =>
      r
        .write('bin', 'a\0b')
        .write('edited', 'one\n')
        .git('add', '.')
        .git('commit', '-qm', 'files')
        .chmod('a.js', 0o755)
        .chmod('bin', 0o755)
        .chmod('edited', 0o755)
        .write('edited', 'two\n')
        .git('add', '.'),
    [
      ['diff', '--cached'],
      ['diff', '--cached', '--stat'],
      ['diff', '--cached', '--numstat'],
      ['commit', '-qm', 'modes'],
      ['diff', 'HEAD~1', 'HEAD'],
      ['show'],
    ],
  );
  const words = (said: unknown) =>
    // Not rifty's: the `index` line. It always writes the counts of a hunk.
    JSON.stringify(said)
      .replace(/index [0-9a-f.]+\\n/g, '')
      .replaceAll('@@ -1 +1 @@', '@@ -1,1 +1,1 @@');
  expect(words(rifty.said)).toBe(words(git.said));
});

it('diff.renameLimit in every form of a number; copies are refused only where they can show', async () => {
  const added = (r: Repo) => r.write('a.js', 'two\n').write('new.js', 'new\n').git('add', '.');
  const { git, rifty } = await session(added, [
    ...['1k', '0x10', '010', '-1', '2147483648', 'many'].map((limit) => [
      '-c',
      `diff.renameLimit=${limit}`,
      ...names(),
    ]),
    ['-c', 'diff.renames=copies', 'diff', '--cached', '--name-only'],
    ['-c', 'diff.renames=copies', ...names('--', 'a.js')],
  ]);
  expect(rifty).toEqual(git);
  const alone = await session(
    (r) => r.write('new.js', 'new\n').git('add', '.'),
    [['-c', 'diff.renames=copies', ...names('--diff-filter=ACM')]],
  );
  expect(alone.rifty).toEqual(alone.git);
  const refused = await session(added, [['-c', 'diff.renames=copies', ...names()]]);
  expect(refused.rifty.said).toMatchObject([
    { code: 128, err: 'Not implemented: git.diff.copies\n' },
  ]);
});

it('a bad core.abbrev of the file, a bare tag.gpgSign: refused before anything is written', async () => {
  const { git, rifty } = await session(
    (r) => r.git('config', 'core.abbrev', '3'),
    [['commit', '--allow-empty', '-m', 'no']],
  );
  expect(rifty.said).toMatchObject([
    { code: 1, err: expect.stringContaining('abbrev length out of range: 3') },
  ]);
  expect([rifty.refs, rifty.tip]).toEqual([git.refs, git.tip]);
  for (const signed of ['gpgSign', 'gpgSign = 01', 'forceSignAnnotated']) {
    const tag = await session(
      (r) =>
        r.write('.git/config', `${readFileSync(join(r.dir, '.git/config'))}[tag]\n\t${signed}\n`),
      [['tag', '-m', 'v', 'v']],
    );
    expect(tag.rifty.said).toMatchObject([{ code: 128 }]);
    expect(tag.rifty.refs).toBe(tag.git.refs);
  }
});

it('a repository without a config file has the settings of the command', async () => {
  const { git, rifty } = await session(
    (r) => r.rm('.git/config'),
    [
      ['-c', 'core.abbrev=10', 'rev-parse', '--short', 'HEAD'],
      ['-c', 'core.abbrev=40', 'commit', '--allow-empty', '-m', 'long'],
    ],
  );
  expect(rifty.said).toEqual(git.said);
});

it("git's own apply takes the patch of a change of mode, alone and with an edit", async () => {
  const { rifty } = await session(
    (r) =>
      r.chmod('a.js', 0o755).chmod('old.js', 0o755).write('old.js', 'edited\n').git('add', '.'),
    [['diff', '--cached']],
  );
  const copy = join(root, 'applied');
  cpSync(base, copy, { recursive: true });
  const patch = (rifty.said[0] as { out: string }).out;
  writeFileSync(join(root, 'patch'), patch);
  native(copy, ['status']); // the copy's own times into its index
  const run = native(copy, ['apply', '--index', join(root, 'patch')]);
  expect([run.code, run.err]).toEqual([0, '']);
  expect(native(copy, ['diff', '--cached', '--summary']).out).toBe(
    ' mode change 100644 => 100755 a.js\n mode change 100644 => 100755 old.js\n',
  );
  expect(readFileSync(join(copy, 'old.js'), 'utf8')).toBe('edited\n');
});

it('a hook picks staged files by their ending through grep, also when there are none', async () => {
  const pick =
    "git diff --cached --name-only --diff-filter=ACM | grep '\\.js$' | xargs -r echo lint";
  const { git, rifty } = await session(
    (r) =>
      r
        .write('.git/hooks/pre-commit', `#!/bin/sh\n${pick}\n`)
        .chmod('.git/hooks/pre-commit', 0o755)
        .write('a.js', 'two\n')
        .write('b.txt', 'text')
        .git('add', '.'),
    [
      ['commit', '-m', 'both'],
      ['commit', '--allow-empty', '-m', 'none'],
    ],
  );
  expect(rifty).toEqual(git);
});

it('a patch without a hunk for a changed file is refused, not applied without it', async () => {
  const { rifty } = await session(
    (r) => r.write('a.js', 'one').write('old.js', 'edited\n'),
    [['diff']],
  );
  const { out } = rifty.said[0] as { out: string };
  installMemoryFs();
  load(base, '/r');
  const shell = new Shell({ cwd: '/r', env: ENV });
  syncMirror().writeFileSync('/patch', new TextEncoder().encode(out));
  const run = await shell.run('git apply /patch');
  expect(run.exitCode).toBe(128);
  expect((await shell.run('git status -s')).stdout).toBe('');
});
