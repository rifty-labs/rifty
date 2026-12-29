import { mkdirSync } from 'node:fs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { Repo, base, native, root, session } from './_host-git.ts';

beforeAll(() => {
  mkdirSync(base);
  new Repo(base)
    .git('init', '-b', 'main')
    .write('src/app.ts', 'staged\n')
    .write('src/a b.ts', 'export enum One {}\r\nexport enum Two {}')
    .write('src/é".ts', 'export enum Three {}')
    .write('src/sub/lib.ts', 'Export enum Four {}')
    .write('src/empty', '')
    .write('src/bin', 'before\0export enum\nexport enum\n')
    .write('root.ts', 'export enum Root {}\n')
    .write('gone', 'export enum')
    .write('replaced', 'export enum')
    .link('root.ts', 'link')
    .git('add', '-A')
    .git('update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},module`);
});

function edit(r: Repo) {
  r.write('src/app.ts', 'first\nexport enum App {}\n')
    .write('new.ts', 'export enum')
    .rm('gone')
    .rm('replaced')
    .link('root.ts', 'replaced')
    .write('module/file', 'export enum');
}

for (const cwd of ['', 'src']) {
  it(`Vue's scan before the first commit and git grep from ${cwd || 'root'}`, async () => {
    const { git, rifty } = await session(
      edit,
      [
        ['grep', 'export enum'],
        ['grep', '-n', 'export enum', '--', '*.ts', ':!sub'],
        ['grep', '-l', '-e', '^Export', '-e', 'enum.*{}$', '--', '.'],
        ['grep', '-ni', 'export enum', '--', cwd ? '..' : 'src'],
        ['grep', '-E', 'enum (App|Root)', cwd ? 'app.ts' : 'src'],
        ['grep', '-F', '{}', '--', ':(glob)**/*.ts'],
        ['grep', '-h', '-eexport', '-e', 'enum'],
        ['grep', '-c', 'enum'],
        ['grep', '-q', 'enum'],
        ['grep', '-I', 'enum'],
        ['grep', '--', '-n'],
        ['grep', 'staged'],
        ['grep', 'root.ts'],
        ['grep', 'enum', '--', 'gone'],
        ['grep', '-n', ''],
        ['grep', '^$'],
        ['-c', 'core.quotePath=false', 'grep', '-l', 'enum'],
        ['grep', '['],
        ['grep'],
      ],
      cwd,
    );
    expect(rifty.said).toEqual(git.said);
  });
}

it('diff, -diff and binary override the NUL test, including nested and untracked rules', async () => {
  const { git, rifty } = await session(
    (r) => {
      edit(r);
      r.write('.gitattributes', '* text=auto eol=lf\n*.ts -diff\nlib.ts linguist-generated\n')
        .write('src/.gitattributes', 'bin diff\napp.ts !diff\n')
        .write('.git/info/attributes', 'app.ts binary\n');
    },
    ['', '-n', '-l', '-h', '-c', '-I'].map((flag) => ['grep', ...(flag ? [flag] : []), 'enum']),
  );
  expect(rifty.said).toEqual(git.said);
});

it('searches an unmerged worktree file once', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.git('commit', '-qm', 'base')
        .git('switch', '-qc', 'side')
        .write('root.ts', 'export enum Side')
        .git('commit', '-qm', 'side', 'root.ts')
        .git('switch', '-q', 'main')
        .write('root.ts', 'export enum Main')
        .git('commit', '-qm', 'main', 'root.ts')
        .fails('merge', 'side');
    },
    [['grep', '-n', 'enum', '--', 'root.ts']],
  );
  expect(rifty.said).toEqual(git.said);
});

it('refuses revisions, options and path magic before writing', async () => {
  const flags = [
    '--cached',
    '--untracked',
    '--no-index',
    '-P',
    '-A',
    '-B',
    '-C',
    '-O',
    '--and',
    '-p',
    '-W',
    '--recurse-submodules',
  ];
  const { rifty } = await session(
    (r) => r.git('commit', '-qm', 'base'),
    [
      ...flags.map((flag) => ['grep', flag, 'enum']),
      ['grep', 'enum', 'HEAD'],
      ['grep', '-e', 'enum', 'main', '--', 'src'],
      ['grep', 'enum', '--', 'src', ':(icase)root.ts'],
    ],
  );
  expect(rifty.said).toMatchObject(
    [...flags.map((f) => f.replace(/^-+/, '')), 'revision', 'revision', 'pathspec.icase'].map(
      (name) => ({
        code: 128,
        out: '',
        err: expect.stringContaining(`git.grep.${name}`),
      }),
    ),
  );
});

it('names repository settings that change the output', async () => {
  for (const key of ['lineNumber', 'column', 'fullName', 'extendedRegexp', 'patternType']) {
    const { rifty } = await session(
      (r) => r.git('config', `grep.${key}`, key === 'patternType' ? 'perl' : 'true'),
      [['grep', 'enum']],
    );
    expect(rifty.said).toMatchObject([
      { code: 128, out: '', err: expect.stringContaining(`grep.${key.toLowerCase()}`) },
    ]);
  }
});

it('outside a repository', async () => {
  const shell = new Shell({ cwd: '/', fileSystem: new MemoryFsSync() });
  const { exitCode, stdout, stderr } = await shell.run('git grep enum');
  expect({ code: exitCode, out: stdout, err: stderr }).toEqual(native(root, ['grep', 'enum']));
});

it('the regex dialect of git, binary boundaries and option terminators', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.write('bin', 'a\0b\na\nb\n')
        .write('edge', `${'x'.repeat(7999)}\0yes`)
        .write('text', `${'x'.repeat(8000)}\0yes`)
        .write('-n', '-n\n')
        .git('add', '--', 'bin', 'edge', 'text', '-n');
    },
    [
      ['grep', '-c', 'a.b', '--', 'bin'],
      ['grep', '-c', 'a[^x]b', '--', 'bin'],
      ['grep', '-Il', 'yes'],
      ['grep', '--', '-n', '--', '-n'],
      ['grep', '-e', '-n', '--', '-n'],
      ['grep', '-neenum', '-e', 'One', '--', 'src'],
      ['grep', 'enum', '-n'],
      ['grep', 'enum', 'gone-away'],
      ['grep', '-e', '['],
      ['grep', '-E', 'foo{'],
      ['grep', '-E', 'foo{xyz}'],
      ['grep', '-E', '*foo'],
      ['grep', 'foo**'],
      ['grep', '\\)'],
      ['grep', '\\(a*\\)*', '--', 'bin'],
      ['grep', '-e'],
    ],
  );
  expect(rifty.said).toEqual(git.said);
});

it('never silently reads a changed file marked assume-unchanged', async () => {
  const { rifty } = await session(
    (r) => r.git('update-index', '--assume-unchanged', 'src/app.ts').write('src/app.ts', 'enum'),
    [['grep', 'enum']],
  );
  expect(rifty.said).toMatchObject([
    { code: 128, out: '', err: expect.stringContaining('git.grep.assume-unchanged') },
  ]);
});

it('an ordinary named diff driver leaves the NUL test in force', async () => {
  const { git, rifty } = await session(
    (r) => r.write('.gitattributes', '* text=auto eol=lf\nsrc/* diff=typescript\n'),
    [
      ['grep', 'enum'],
      ['config', 'diff.typescript.binary', 'true'],
      ['grep', 'enum'],
      ['config', 'diff.typescript.binary', 'false'],
      ['grep', 'enum'],
    ],
  );
  expect(rifty.said).toEqual(git.said);
});

it('a regular file replacing a tracked link or submodule stays out of the search', async () => {
  const { git, rifty } = await session(
    (r) => r.rm('link').write('link', 'enum').write('module', 'enum'),
    [['grep', 'enum', '--', 'link', 'module']],
  );
  expect(git.said).toMatchObject([{ code: 1, out: '', err: '' }]);
  expect(rifty.said).toEqual(git.said);
});
