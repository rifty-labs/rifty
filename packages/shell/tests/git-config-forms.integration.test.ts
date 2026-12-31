import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { pair } from './_git-config-pair.ts';
import { Repo, base, load, native, root, session } from './_host-git.ts';

beforeAll(() => {
  new Repo(base).mkdir('.').git('init', '-q', '-b', 'main').mkdir('sub');
});

// Keep the host harness's maintenance settings out of an unscoped --list.
const clean = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '0' };

it('simple-git-hooks reads only the repository, even in a child of git -c', async () => {
  const child = ['-c', 'core.hooksPath=once', 'config'];
  const { git, rifty } = await session(
    () => {},
    [
      [...child, '--local', 'core.hooksPath'],
      [...child, '--local', 'core.hooksPath', '.custom'],
      [...child, '--local', '--get', 'core.hooksPath'],
      [...child, '--get', '--local', 'core.hooksPath'],
      [...child, '--show-origin', 'core.hooksPath'],
      [...child, '--get-all', '--show-origin', 'core.hooksPath'],
      ['config', '--local', '--get-all', 'core.hooksPath'],
    ],
    'sub',
    { GIT_CONFIG_PARAMETERS: "'core.hookspath'='inherited'" },
  );
  expect(rifty).toEqual(git);
});

it('simple-git reads origins, repeated values and the difference between a bare and an empty setting', async () => {
  const { git, rifty } = await session(
    (r) =>
      r.write('.git/config', '[A "B.c"]\n flag\n empty =\n value = first\n[core]\n bare = false\n'),
    [
      ['config', '--local', 'user.name', 'alpha'],
      ['config', '--local', '--add', 'user.name', 'beta'],
      ['config', '--local', '--null', '--show-origin', '--get-all', 'User.Name'],
      ['config', '--list', '--show-origin', '--null', '--local'],
      ['config', '--show-origin', 'a.B.c.flag'],
      ['config', '--add', 'A.B.c.Value', ' #2\nnext'],
      ['config', '--local', '--get-all', 'a.b.c.value'],
      ['config', '--local', 'a.B.c.value'],
      ['config', '--local', 'user.name', 'refused'],
      ['config', '--local', 'core.hooksPath', '-hooks'],
      ['config', '--local', '-lz'],
      ['config', '--list'],
      [
        '-c',
        'user.name=last',
        '-c',
        'core.quotePath',
        'config',
        '--show-origin',
        '--null',
        '--list',
      ],
      ['-c', 'user.name=last', 'config', '--null', '--show-origin', '--get-all', 'user.name'],
    ],
    '',
    clean,
  );
  expect(rifty).toEqual(git);
});

it('commitlint selects both comment keys in file order', async () => {
  const { git, rifty } = await session(
    (r) => r.write('.git/config', '[core]\n commentString = //\n commentChar = %\n'),
    [
      ['config', '--get-regexp', '^core\\.comment(char|string)$'],
      ['config', '--local', '--null', '--show-origin', '--get-regexp', '^CORE\\.COMMENT'],
      ['config', '--get-regexp', '^missing'],
      ['config', '--get-regexp', '['],
    ],
    '',
    clean,
  );
  expect(rifty).toEqual(git);
});

it('outside a repository --local fails, while a plain read can see command settings', async () => {
  installMemoryFs();
  const shell = new Shell({ cwd: '/' });
  for (const args of [
    '--local core.hooksPath',
    '--local --list',
    '--local user.name x',
    '--add user.name x',
    '--get-all user.name',
    '--list',
  ]) {
    const line = ['-c', 'user.name=One', 'config', ...args.split(' ')];
    const run = await shell.run(`git ${line.join(' ')}`);
    expect({ code: run.exitCode, out: run.stdout, err: run.stderr }, args).toEqual(
      native(root, line, clean),
    );
  }
});

it('adding a value preserves unfamiliar bytes and comments in place', async () => {
  const { config, run, cwd, disk } = await pair();
  config(
    Buffer.from(
      '[user]\n name = One # first\n email = e\n; keep\n[other "Z"]\n unknown = \xff\n',
      'latin1',
    ),
  );
  await run('config', '--local', '--add', 'user.name', 'two #2');
  expect(Buffer.from(disk.readFileBytesSync('/r/.git/config'))).toEqual(
    readFileSync(join(cwd, '.git/config')),
  );
});

it('unsupported forms refuse by name before writing', async () => {
  const { disk } = await pair();
  const shell = new Shell({ cwd: '/r' });
  const before = disk.readFileBytesSync('/r/.git/config');
  for (const args of [
    '--unset user.name',
    '--bool core.bare',
    '--type=bool core.bare',
    'get user.name',
    'set user.name Test',
    'list',
    '--global user.name Test',
    '--system user.name',
    '--worktree user.name',
  ]) {
    const result = await shell.run(`git config ${args}`);
    expect(result.exitCode, args).toBe(128);
    expect(result.stderr, args).toContain(
      `Not implemented: git.config.${args.replace(/^--/, '').split(/[ =]/)[0]}`,
    );
  }
  expect(disk.readFileBytesSync('/r/.git/config')).toEqual(before);
});

it('two --add writers both reach the file [fault: concurrent-same-key]', async () => {
  await pair();
  const run = (arg: string) => new Shell({ cwd: '/r' }).run(`git config --local ${arg}`);
  const writers = await Promise.all(['One', 'Two'].map((value) => run(`--add user.name ${value}`)));
  expect(writers.map((r) => r.exitCode)).toEqual([0, 0]);
  expect((await run('--get-all user.name')).stdout.trim().split('\n').sort()).toEqual([
    'One',
    'Two',
  ]);
});

it('only the replaced setting loses its inline comment, as in Git', async () => {
  const { config, run, disk, cwd } = await pair();
  config('[user]\n; before\n\tname = "X#2;Y"  ; original\n# after\n\temail = e # keep\n');
  await run('config', '--local', 'user.name', 'New');
  expect(Buffer.from(disk.readFileBytesSync('/r/.git/config'))).toEqual(
    readFileSync(join(cwd, '.git/config')),
  );
});

it('a subdirectory sees the same origin, a linked worktree still refuses at its gitfile', async () => {
  const dir = join(root, 'primary');
  new Repo(dir)
    .mkdir('.')
    .git('init', '-q', '-b', 'main')
    .git('config', 'user.name', 'Jo')
    .git('commit', '--allow-empty', '-qm', 'base')
    .git('worktree', 'add', '-q', '--detach', 'wt', 'HEAD')
    .mkdir('sub')
    .mkdir('wt/sub');
  installMemoryFs();
  load(dir, '/r');
  const args = ['config', '--local', '--show-origin', 'user.name'];
  const line = `git ${args.join(' ')}`;
  const sub = await new Shell({ cwd: '/r/sub' }).run(line);
  expect(sub.stdout).toBe(native(join(dir, 'sub'), args).out);
  expect(sub.stdout).toBe('file:.git/config\tJo\n');
  expect(native(join(dir, 'wt/sub'), args).out).toBe(`file:${dir}/.git/config\tJo\n`);
  const linked = await new Shell({ cwd: '/r/wt/sub' }).run(line);
  expect([linked.exitCode, linked.stdout]).toEqual([128, '']);
  expect(linked.stderr).toContain('Not implemented: git.gitfile');
});

it('a missing config is different from an empty one for --local --list', async () => {
  const { git, rifty } = await session(
    (r) => r.rm('.git/config'),
    [
      ['config', '--local', '--list'],
      ['config', '--local', 'user.name'],
      ['config', '--list'],
      ['config', '--local', '--add', 'user.name', 'One'],
      ['config', '--local', '--list'],
    ],
    '',
    clean,
  );
  expect(rifty).toEqual(git);
});

it('a list redirected to a file retains non-UTF-8 bytes', async () => {
  const { config, disk } = await pair();
  config(Buffer.from('[other]\n unknown = caf\xe9\n', 'latin1'));
  const result = await new Shell({ cwd: '/r' }).run('git config --local --list >out');
  expect(result.exitCode).toBe(0);
  expect(Buffer.from(disk.readFileBytesSync('/r/out'))).toEqual(
    Buffer.from('other.unknown=caf\xe9\n', 'latin1'),
  );
});

it('local reads stay in one file, an unscoped list cannot silently omit an include', async () => {
  const { config, write, run, oracle } = await pair();
  config('[include]\n path = ../conf\n[user]\n name = Local\n');
  write('conf', '[user]\n name = Included\n email = included@example.invalid\n');
  await run('config', '--local', '--list', '--show-origin');
  expect(oracle('config', '--get-all', 'user.name').stdout).toContain('Included\n');
  const shell = new Shell({ cwd: '/r' });
  expect((await shell.run('git config user.name')).stdout).toBe('Local\n');
  expect((await shell.run('git config --local user.email')).exitCode).toBe(1);
  for (const args of [
    'user.email',
    '--get user.email',
    '--list',
    '--get-all user.name',
    '--get-regexp ^user',
  ]) {
    const result = await shell.run(`git config ${args}`);
    expect(result.exitCode).toBe(128);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Not implemented: git.config.include');
  }
});

it('an origin is not named when a later include can hold the value in force', async () => {
  const { config, write, oracle } = await pair();
  config('[a]\n key = Local\n[include]\n path = ../conf\n');
  write('conf', '[a]\n key = Included\n');
  expect(oracle('config', '--show-origin', '--get', 'a.key').stdout).toContain('../conf');
  const shell = new Shell({ cwd: '/r' });
  for (const args of ['--show-origin a.key', '--show-origin --get a.key']) {
    const result = await shell.run(`git config ${args}`);
    expect([result.exitCode, result.stdout], args).toEqual([128, '']);
    expect(result.stderr).toContain('Not implemented: git.config.include');
  }
  const local = await shell.run('git config --local --show-origin a.key');
  expect(local.stdout).toBe('file:.git/config\tLocal\n');
});

it('GIT_CONFIG names another file: nothing is read or written in its place', async () => {
  const { config, write, disk } = await pair();
  config('[user]\n name = Local\n');
  write('other', '[user]\n name = Other\n');
  const before = disk.readFileBytesSync('/r/.git/config');
  const shell = new Shell({ cwd: '/r' });
  for (const args of [
    '--add user.name New',
    '--local user.name New',
    'user.name New',
    'user.name',
  ]) {
    const result = await shell.run(`GIT_CONFIG=other git config ${args}`);
    expect([result.exitCode, result.stdout], args).toEqual([128, '']);
    expect(result.stderr, args).toContain('Not implemented: git.GIT_CONFIG');
  }
  expect(disk.readFileBytesSync('/r/.git/config')).toEqual(before);
});

it('conflicting actions, bad names and missing operands fail before a write', async () => {
  const { git, rifty } = await session(
    () => {},
    [
      ['config', '--list', '--get'],
      ['config', '--get', '--add', 'user.name', 'Test'],
      ['config', '--add', 'user.name'],
      ['config', '--show-origin', 'user.name', 'Test'],
      ['config', '--list', 'user.name'],
      ['config', '--local', '--get-all'],
      ['config', '--local', 'abc'],
      ['config', '--local', 'name.', 'Text'],
      ['config', '--local', 'a.1b', 'Text'],
      ['config', '--local', '--get-regexp', '*'],
      ['config', '--local', '--', 'user.name', '--local'],
      ['config', '--local', 'user.name'],
    ],
    '',
    clean,
  );
  expect(rifty).toEqual(git);
});

it('extensions.worktreeConfig: .git/config.worktree after .git/config, -c after both; written: .git/config', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.git('config', 'extensions.worktreeConfig', 'true').git('config', 'core.hooksPath', 'local');
      r.write('.git/config.worktree', '[core]\n\thooksPath = custom\n');
    },
    [
      ['config', 'core.hooksPath'],
      ['config', '--get-all', 'core.hooksPath'],
      ['config', '--show-origin', 'core.hooksPath'],
      ['config', '--show-origin', '--get-all', 'core.hooksPath'],
      ['config', '--local', '--get-all', 'core.hooksPath'],
      ['config', '--list', '--show-origin'],
      ['-c', 'core.hooksPath=once', 'config', '--show-origin', '--get-all', 'core.hooksPath'],
      ['config', 'core.hooksPath', 'written'],
      ['config', 'core.hooksPath'],
      ['config', 'extensions.worktreeConfig', 'false'],
      ['config', '--get-all', 'core.hooksPath'],
      ['config', 'extensions.worktreeConfig', 'maybe'],
      ['config', 'core.hooksPath'],
    ],
    'sub',
    clean,
  );
  expect(rifty).toEqual(git);
});

// The one error of the first reading of the config that is no longer `git: …`, status 1.
it('a bad boolean for extensions.worktreeConfig stops every command, --local too', async () => {
  const { git, rifty } = await session(
    (r) => r.git('config', 'extensions.worktreeConfig', 'maybe'),
    [['status', '--short'], ['branch'], ['config', '--local', 'core.bare'], ['log']],
    '',
    clean,
  );
  expect(rifty).toEqual(git);
});

it('a .git/config.worktree git cannot read stops every command, without the extension none', async () => {
  const lines = [
    ['status', '--short'],
    ['config', 'core.bare'],
  ];
  const bad = (r: Repo) => r.write('.git/config.worktree', '[core\n');
  const off = await session(bad, lines, '', clean);
  expect(off.rifty).toEqual(off.git);
  const on = await session(
    (r) => bad(r.git('config', 'extensions.worktreeConfig', 'true')),
    lines,
    '',
    clean,
  );
  // rifty names the line as its gap: `git.config (bad config line 1 …)`.
  const codes = ({ said }: typeof on.git) => said.map((line) => (line as { code: number }).code);
  expect(codes(on.rifty)).toEqual([128, 128]);
  expect(codes(on.git)).toEqual([128, 128]);
});

const HOOKS = '[core]\n\thooksPath = custom\n';
const ON = '[extensions]\n\tworktreeConfig = true\n';
const READS = [
  ['config', '--show-origin', '--get-all', 'core.hooksPath'],
  ['status', '--short'],
];
/** `config`: the whole text of `.git/config`, from what `git init` wrote. */
const layers = (config: (text: string) => string, own: string) => (r: Repo) => {
  const file = join(r.dir, '.git/config');
  writeFileSync(file, config(readFileSync(file, 'utf8')));
  r.write('.git/config.worktree', own);
};
const versioned = (line: string) => (text: string) =>
  text.replace(/^\trepositoryformatversion.*\n/m, line) + ON;

it.each<[string, (r: Repo) => void]>([
  ['a BOM before config.worktree', layers((text) => text + ON, `\uFEFF${HOOKS}`)],
  ['a BOM alone in config.worktree', layers((text) => text + ON, '\uFEFF')],
  // Then git goes by no extension, and pushes, runs hooks and commits by `.git/config` alone.
  ['no core.repositoryformatversion', layers(versioned(''), HOOKS)],
  [
    'core.repositoryformatversion = -1',
    layers(versioned('\trepositoryformatversion = -1\n'), HOOKS),
  ],
  [
    'the version in config.worktree alone',
    layers(versioned(''), `[core]\n\trepositoryformatversion = 0\n${HOOKS}`),
  ],
  ['core.repositoryformatversion = 1', layers(versioned('\trepositoryformatversion = 1\n'), HOOKS)],
  [
    'extensions.worktreeConfig = maybe, then true',
    layers((text) => text + ON.replace('true', 'maybe') + ON, HOOKS),
  ],
])('extensions.worktreeConfig beside git: %s', async (_, setup) => {
  const { git, rifty } = await session(setup, READS, '', clean);
  expect(rifty).toEqual(git);
});

it('a bad boolean for extensions.worktreeConfig stops init of the same repository, not of another', async () => {
  const { git, rifty } = await session(
    (r) => r.git('config', 'extensions.worktreeConfig', 'maybe'),
    [['init'], ['init', '-b', 'main'], ['init', '-q', 'sub']],
    '',
    clean,
  );
  expect(rifty.said).toEqual(git.said);
});

it('-c after .git/config.worktree in every command, not in git config alone', async () => {
  const mode = ['-c', 'core.filemode=true'];
  const { git, rifty } = await session(
    (r) => {
      r.write('a', '1\n').write('b', '1\n').git('add', '.').git('commit', '-qm', 'one');
      r.git('config', 'extensions.worktreeConfig', 'true');
      r.write('.git/config.worktree', '[core]\n\tabbrev = 12\n\tfilemode = false\n');
      r.chmod('a', 0o755);
    },
    [
      ['log', '--oneline'],
      ['-c', 'core.abbrev=5', 'log', '--oneline'],
      ['-c', 'core.abbrev=5', 'rev-parse', '--short', 'HEAD'],
      ['status', '--short'],
      [...mode, 'status', '--short'],
      [...mode, 'reset'],
      [...mode, 'add', 'a'],
      [...mode, 'status', '--short'],
    ],
    '',
    clean,
  );
  expect(rifty).toEqual(git);
});

it.each<[string, shared: string, own: string]>([
  ['true in .git/config', 'true', ''],
  ['true in config.worktree', 'false', 'true'],
  ['input in config.worktree', 'false', 'input'],
  ['false in config.worktree', 'true', 'false'],
])('core.autocrlf, %s: every command by the same layers', async (_, shared, own) => {
  const setup = (r: Repo) => {
    r.write('.gitattributes', 'raw -text\n').write('raw', 'a\n').write('t', 'a\n');
    r.git('add', '.').git('commit', '-qm', 'one');
    r.git('config', 'extensions.worktreeConfig', 'true').git('config', 'core.autocrlf', shared);
    if (own) r.write('.git/config.worktree', `[core]\n\tautocrlf = ${own}\n`);
    r.write('raw', 'a\r\nb\r\n').write('t', 'a\r\nb\r\n');
  };
  const rows = [
    [['add', '.']],
    [['commit', '-qam', 'two']],
    [['commit', '-qm', 'two', 'raw', 't']],
    [['stash'], ['stash', 'pop']],
    [
      ['status', '--short'],
      ['ls-files', '-m'],
    ],
  ];
  for (const lines of rows) {
    const { git, rifty } = await session(setup, lines, '', clean);
    // git also warns of the line ends it will replace.
    const held = ({ said, ...rest }: typeof git) => ({
      ...rest,
      codes: said.map((line) => (line as { code: number }).code),
    });
    expect(held(rifty), String(lines[0])).toEqual(held(git));
  }
});
