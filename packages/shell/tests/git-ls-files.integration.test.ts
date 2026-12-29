import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { vi } from 'vitest';
import { beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { Repo, base, session } from './_host-git.ts';

beforeAll(() => {
  mkdirSync(base);
  const r = new Repo(base).git('init', '-b', 'main');
  for (const name of [
    'root.js',
    'package.json',
    'pkg/src/a.js',
    'pkg/src/b.js',
    'pkg/other.js',
    'app/[slug]/page.tsx',
    'app/s/page.tsx',
    'app/[slug]/foo.js',
    'app/s/bar.js',
    'file[.js',
    'pkg/é.txt',
    'pkg/a b',
    'pkg/tab\tfile',
    'pkg/line\nfile',
    'pkg/sub/deep/x.js',
    'gone',
    'lost',
    'tool',
    'file',
  ]) {
    r.write(name, 'initial\n');
  }
  r.write('.gitignore', 'node_modules/\n*.skip\n')
    .link('root.js', 'link')
    .git('add', '-A')
    .git('commit', '-m', 'base');
});
const work = (r: Repo) =>
  r
    .write('root.js', 'staged\n')
    .write('pkg/src/b.js', 'staged\n')
    .write('app/[slug]/page.tsx', 'staged\n')
    .write('app/s/page.tsx', 'staged\n')
    .write('gone', 'staged\n')
    .git('add', '-A')
    .write('root.js', 'dirty\n')
    .write('pkg/src/a.js', 'dirty\n')
    .write('pkg/other.js', 'dirty\n')
    .write('pkg/src/new.js', 'new')
    .write('pkg/src/data.skip', 'skipped')
    .write('outer.js', 'new')
    .write('pkg/doc/other.txt', 'text')
    .write('pkg/doc/deeper/x.js', 'x')
    .write('node_modules/deep/package.json', 'ignored')
    .write('pkg/package.json', '{}')
    .write('pkg/.lintstagedrc.json', '{}')
    .write('pkg/.gitignore', 'hidden/\n')
    .write('pkg/hidden/package.json', 'skipped')
    .write('.git/info/exclude', 'blocked/\n')
    .write('blocked/package.json', 'skipped')
    .rm('gone')
    .rm('lost')
    .rm('link')
    .link('tool', 'link');

const paths = [
  ['*.js'],
  [':(glob)*.js'],
  [':(glob)**/package.json'],
  ['**/*.js'],
  ['*.js', ':!pkg/sub'],
  [':!*.js'],
  [':(exclude)pkg', '*.js'],
  ['file[.js'],
  ['app/[slug]/page.tsx'],
  ['app/[slug]'],
  ['app/[slug]/'],
  ['pkg'],
  ['pkg/'],
  ['pkg?src/*.js'],
  ['pkg[/]src/*'],
  ['pkg/**/?.js'],
  [':(glob)pkg/**/?.js'],
  ['pkg/??.txt'],
  ['pkg/?.txt'],
  ['pkg/src/[[:alpha:]].js'],
  [':/root.js'],
  [':(top,glob)**/*.js'],
  ['missing*.js'],
];
const config = [
  'package.json',
  'package.yaml',
  'package.yml',
  '.lintstagedrc',
  '.lintstagedrc.json',
  '.lintstagedrc.yaml',
  '.lintstagedrc.yml',
  ...['.lintstagedrc', 'lint-staged.config'].flatMap((p) =>
    ['mjs', 'mts', 'js', 'ts', 'cjs', 'cts'].map((ext) => `${p}.${ext}`),
  ),
];

async function compare(lines: string[][], cwd = '') {
  const { git, rifty } = await session(work, lines, cwd);
  expect(rifty).toEqual(git);
}
it('a pre-commit file list never silently omits nested JS', async () =>
  compare([['diff', '--cached', '--name-only', '--', '*.js']]));
it('the 19 config pathspecs used by lint-staged', async () =>
  compare([
    [
      'ls-files',
      '-z',
      '--full-name',
      '-t',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      ...config.map((p) => `:(glob)**/${p}`),
    ],
  ]));
for (const cwd of ['', 'pkg'])
  it(`ls-files from ${cwd || 'root'}`, async () => {
    const lines = [
      [],
      ['-t'],
      ['--deleted'],
      ['-tomcd', '--exclude-standard'],
      ['--cached', '-z', '--full-name'],
      ['-o'],
      ['-m', '--full-name'],
      ['-o', '-z', '--exclude-standard'],
      ...['', cwd ? 'src' : 'pkg/src'].map((p) => [
        '--other',
        '--modified',
        '--exclude-standard',
        '--',
        ...(p ? [p] : []),
      ]),
    ];
    await compare(
      lines.map((flags) => ['ls-files', ...flags]),
      cwd,
    );
  });
for (const command of [
  ['ls-files'],
  ['status', '--porcelain', '-uall'],
  ['diff', '--cached', '--name-only'],
])
  it(`${command[0]}: matching and exclusions`, async () => {
    await compare(paths.map((spec) => [...command, '--', ...spec]));
  });
it('the cwd is literal even when it has brackets', async () =>
  compare(
    [
      ['ls-files', '--full-name', '--', '*.js'],
      ['ls-files', '--', '../../pkg/*.js'],
      ['ls-files', '--', ':/root.js'],
      ['ls-files', '--', ':!*.js'],
    ],
    'app/[slug]',
  ));

it('only mode changed, with and without core.fileMode', async () => {
  const lines = [
    ['ls-files', '-tm'],
    ['config', 'core.fileMode', 'false'],
    ['ls-files', '-tm'],
  ];
  const { git, rifty } = await session((r) => r.chmod('tool', 0o755), lines);
  expect(rifty).toEqual(git);
});
it('unsupported magic and ls-files modes are named, never an empty success', async () => {
  const { rifty } = await session(work, [
    ['ls-files', '--error-unmatch', 'absent'],
    ['ls-files', '--', ':(attr:foo)file'],
    ['ls-files', '--', ':(icase)FILE'],
  ]);
  expect(rifty.said).toMatchObject(
    ['error-unmatch', 'pathspec.attr', 'pathspec.icase'].map((name) => ({
      code: 128,
      out: '',
      err: expect.stringContaining(`git.ls-files.${name}`),
    })),
  );
});
it('pre-commit checks a nested staged JS even when the caller takes only stdout', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.write('pkg/src/a.js', 'change\n').git('add', 'pkg/src/a.js');
      r.write(
        '.git/hooks/pre-commit',
        '#!/bin/sh\nfiles=$(git diff --cached --name-only -- "*.js")\nif test -n "$files"; then echo "$files"; exit 1; fi\n',
      ).chmod('.git/hooks/pre-commit', 0o755);
    },
    [['commit', '-m', 'guard']],
  );
  expect(git.said).toMatchObject([{ code: 1, err: 'pkg/src/a.js\n' }]);
  expect(rifty).toEqual(git);
});

it('others skips ignored directories before opening them and cached never reads the worktree', async () => {
  const fs = new MemoryFsSync();
  const write = (path: string, text: string) => fs.writeFileSync(`/r/${path}`, Buffer.from(text));
  fs.mkdirSync('/r/node_modules/pkg', { recursive: true });
  const shell = new Shell({ cwd: '/r', fileSystem: fs });
  write('.gitignore', 'node_modules/\n');
  write('node_modules/pkg/index.js', 'ignored');
  write('file', 'changed');
  expect((await shell.run('git init -q && git add .gitignore')).exitCode).toBe(0);
  const calls = vi.spyOn(fs, 'readdirSync');
  expect(await shell.run('git ls-files --cached')).toMatchObject({
    exitCode: 0,
    stdout: '.gitignore\n',
  });
  expect(calls).not.toHaveBeenCalledWith('/r');
  expect(await shell.run('git ls-files --others --exclude-standard')).toMatchObject({
    exitCode: 0,
    stdout: 'file\n',
  });
  expect(calls.mock.calls.filter(([p]) => p.startsWith('/r/node_modules'))).toEqual([]);
  expect(await shell.run('git ls-files --others')).toMatchObject({
    exitCode: 0,
    stdout: 'file\nnode_modules/pkg/index.js\n',
  });
});

it('a repository within and an ordinary directory with a stray .git', async () => {
  const { git, rifty } = await session(
    (r) =>
      r
        .git('init', '-q', 'child')
        .write('child/inside.js', 'inner')
        .write('dir/.git/file', 'stray')
        .write('dir/inside.js', 'ordinary'),
    [
      ['ls-files', '-to'],
      ['ls-files', '-to', '--', 'child/'],
      ['ls-files', '--others', '--', '*.js'],
    ],
  );
  expect(rifty).toEqual(git);
});
it('an unmerged path has one row per stage', async () => {
  const { git, rifty } = await session(
    (r) =>
      r
        .git('switch', '-qc', 'side')
        .write('root.js', 'side')
        .git('commit', '-qam', 'side')
        .git('switch', '-q', 'main')
        .write('root.js', 'main')
        .git('commit', '-qam', 'main')
        .fails('merge', 'side'),
    [['ls-files', '-tcmd', '--', 'root.js']],
  );
  expect(rifty).toEqual(git);
});

for (const cwd of ['', 'pkg'])
  it(`show names of the tip from ${cwd || 'root'}, without walking back to a matching commit`, async () => {
    const lines = [[], [cwd ? 'src' : 'pkg/src'], [cwd ? 'other.js' : 'pkg/other.js']].map(
      (paths) => ['show', '--name-only', '--pretty=format:', 'HEAD', '--', ...paths],
    );
    const { git, rifty } = await session(
      (r) =>
        r.write('root.js', 'change').write('pkg/src/b.js', 'change').git('commit', '-am', 'tip'),
      lines,
      cwd,
    );
    expect(rifty).toEqual(git);
  });

it('diff implicit patterns and no matches', async () =>
  compare([
    ['diff', '--cached', '--name-only', '*.js'],
    ['diff', '--cached', '--name-only', 'missing*.ts'],
    ['diff', '--name-only', ':!*.js'],
  ]));

for (const [name, content, mode] of [
  ['one', 'a\n', 0o644],
  ['several', 'a\nb\nc\n', 0o644],
  ['empty', '', 0o644],
  ['exec', '#!/bin/sh\nexit 0\n', 0o755],
  ['no-final-lf', 'a\nlast', 0o644],
] as const)
  it(`a filtered patch adds and deletes ${name}`, async () => {
    const { git, rifty } = await session(
      (r) =>
        r
          .write('old.js', content)
          .chmod('old.js', mode)
          .git('add', 'old.js')
          .git('commit', '-qm', 'old')
          .git('rm', 'old.js')
          .write('untouched.txt', 'ignore\n')
          .write('new.js', content ? `b${content}` : content)
          .chmod('new.js', mode)
          .git('add', '-A'),
      [
        ['diff', '--cached', '--', 'old*.js'],
        ['diff', '--cached', '--', 'new*.js'],
      ],
    );
    expect(rifty).toEqual(git);
  });

it('git and rifty both apply the filtered patch produced by rifty', async () => {
  const { git, rifty } = await session(
    (r) =>
      r
        .git('rm', 'pkg/src/b.js')
        .write('skip.md', 'no\n')
        .write('pkg/new.js', 'added\nsecond\n')
        .git('add', '-A'),
    [['diff', '--cached', '--', '*.js']],
  );
  expect(rifty).toEqual(git);
  const patch = (rifty.said[0] as { out: string }).out;
  const applied = await session((r) => r.write('input.patch', patch), [['apply', 'input.patch']]);
  expect(applied.git.said).toMatchObject([{ code: 0, err: '', out: '' }]);
  expect(applied.git.status).toContain(' D pkg/src/b.js');
  expect(applied.git.files).toContain('pkg/new.js added\nsecond\n');
  expect(applied.rifty).toEqual(applied.git);
});

it('show --name-only of anything but a commit is refused by name, never names alone', async () => {
  const { git, rifty } = await session(
    (r) =>
      r.git('tag', '-a', 'v1', '-m', 'words').git('tag', 'light').git('tag', 'src', 'HEAD:pkg'),
    [
      ['light'],
      ['v1'],
      ['HEAD:pkg'],
      ['HEAD:root.js'],
      ['src'],
      ['light..v1'],
      ...['-p', '-s', '-1', '--stat'].map((flag) => [flag, 'HEAD']),
    ].map((words) => ['show', '--name-only', '--pretty=format:', ...words]),
  );
  expect(rifty.said[0]).toEqual(git.said[0]);
  const names = ['tag', 'object', 'object', 'object', 'range', 'p', 's', '1', 'stat'];
  expect(rifty.said.slice(1)).toMatchObject(
    names.map((name) => ({
      code: 128,
      out: '',
      err: expect.stringContaining(`git.show.${name}\n`),
    })),
  );
});

it('an edit of the same size right after git add is seen, in the same millisecond too', async () => {
  const fs = new MemoryFsSync();
  const write = (text: string) => fs.writeFileSync('/r/file', Buffer.from(text));
  fs.mkdirSync('/r', { recursive: true });
  const shell = new Shell({ cwd: '/r', fileSystem: fs });
  const says = async (line: string) => (await shell.run(`git ${line}`)).stdout;
  await says('init -q');
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    write('one');
    await says('add file');
    write('two');
    expect(await says('ls-files -m')).toBe('file\n');
    expect(await says('status --porcelain')).toBe('AM file\n');
    expect(await says('diff --name-only')).toBe('file\n');
    // A new file under the name starts with the time of the old one.
    clock.mockReturnValue(now + 10);
    fs.rmSync('/r/file', {});
    write('one');
    await says('add file');
    fs.rmSync('/r/file', {});
    write('two');
    expect(await says('ls-files -m')).toBe('file\n');
    // Once the index is later than the file, an unchanged stat needs no content.
    clock.mockReturnValue(now + 20);
    await says('add file');
    const reads = vi.spyOn(fs, 'readFileBytesSync');
    expect(await says('ls-files -m')).toBe('');
    expect(reads.mock.calls.filter(([path]) => path === '/r/file')).toEqual([]);
  } finally {
    clock.mockRestore();
  }
});

it('a patch of names with a space applies in both', async () => {
  const { git, rifty } = await session(
    (r) => r.git('rm', '-q', 'pkg/a b').write('new dir/c d.js', 'added\n').git('add', '-A'),
    [['diff', '--cached']],
  );
  const patch = (rifty.said[0] as { out: string }).out;
  const applied = await session((r) => r.write('p.patch', patch), [['apply', 'p.patch']]);
  expect(applied.git.said).toMatchObject([{ code: 0, err: '' }]);
  expect(applied.git.files).toContain('new dir/c d.js added\n');
  expect(applied.rifty).toEqual(applied.git);
  expect(rifty).toEqual(git);
});

it('commands that write refuse every pattern before they write', async () => {
  const writers = [
    ['add'],
    ['rm', '-f'],
    ['restore'],
    ['restore', '--staged'],
    ['checkout', '--'],
    ['commit', '-m', 'c', '--'],
    ['reset', '--'],
  ];
  const patterns = ['*.js', 'pkg/?.js', ':!root.js', ':(glob)**/*.js', ':/root.js', 'pkg\\/*'];
  const { rifty } = await session(
    work,
    writers.flatMap((line) => patterns.map((pattern) => [...line, pattern])),
  );
  for (const { code, err, line } of rifty.said as { code: number; err: string; line: string[] }[])
    expect([line, code !== 0, err]).toEqual([line, true, expect.stringContaining('pathspec')]);
  const before = (await session(work, [])).git;
  expect({ ...rifty, said: [] }).toEqual({ ...before, said: [] });
});

it('a submodule answers to its name with a slash', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.git('init', '-q', 'sub').write('sub/f', 'x');
      new Repo(join(r.dir, 'sub')).git('add', 'f').git('commit', '-qm', 'sub');
      r.git('-c', 'advice.addEmbeddedRepo=false', 'add', 'sub').git('commit', '-qm', 'sub');
    },
    [
      ['ls-files', '--', 'sub/'],
      ['ls-files', '--', 'sub'],
      ['ls-files', '--', ':!sub/', ':!pkg'],
      ...['sub/*', 's*/', ':!sub/*', ':!s*/', ':(top)sub/', ':(glob)sub/**'].flatMap((spec) => [
        ['ls-files', '--', spec],
        ['diff', '--name-only', 'HEAD~1', 'HEAD', '--', spec],
      ]),
      ['diff', '--name-only', 'HEAD~1', 'HEAD', '--', 'sub/'],
      ['diff', '--name-only', 'HEAD~1', 'HEAD', '--', ':!sub/'],
      ['show', '--name-only', '--pretty=format:', 'HEAD', '--', 'sub/'],
    ],
  );
  expect(rifty.said).toEqual(git.said);
});

it('new files in a tracked directory that became a repository are listed', async () => {
  const { git, rifty } = await session(
    (r) => r.git('init', '-q', 'pkg/src').write('pkg/src/inside.js', 'new'),
    [['ls-files', '-o', '--exclude-standard', '--', '*.js']],
  );
  expect(rifty.said).toEqual(git.said);
});

it('a file that became a link to the same bytes is a change', async () => {
  const same = (r: Repo) =>
    r.write('kind.js', 'target').git('add', 'kind.js').git('commit', '-qm', 'kind').rm('kind.js');
  const names = ['--name-only', '--', '*.js'];
  const staged = await session(
    (r) => same(r).link('target', 'kind.js').git('add', '-A'),
    [
      ['diff', '--cached', ...names],
      ['diff', 'HEAD', ...names],
    ],
  );
  expect(staged.rifty.said).toEqual(staged.git.said);
  const loose = await session(
    (r) => same(r).link('target', 'kind.js'),
    [
      ['diff', ...names],
      ['diff', '--', '*.js'],
    ],
  );
  expect(loose.rifty.said).toEqual(loose.git.said);
});

it('the patch of a file that became a link, and back, is a deletion and an addition', async () => {
  const { git, rifty } = await session(
    (r) =>
      r
        .write('kind.js', 'one\ntwo\n')
        .write('edited.js', 'a\n')
        .link('src/a.js', 'to file.js')
        .git('add', '-A')
        .git('commit', '-qm', 'kinds')
        .rm('kind.js')
        .link('src/a.js', 'kind.js')
        .rm('to file.js')
        .write('to file.js', 'now a file\n')
        .git('add', '-A')
        .git('commit', '-qm', 'swap'),
    [
      ['show', 'HEAD'],
      ['diff', 'HEAD~1', 'HEAD', '--', '*.js'],
      ['diff', '--name-status', 'HEAD~1', 'HEAD', '--', '*.js'],
      ['diff', '--stat', 'HEAD~1', 'HEAD', '--', '*.js'],
      ['diff', '--numstat', 'HEAD~1', 'HEAD', '--', '*.js'],
    ],
  );
  expect(rifty.said).toEqual(git.said);
});

it('magic git has no name for is refused, not read as the name of a file', async () => {
  const forms = [...'"#%&\',-;<=>@_`~'].flatMap((c) => [`:${c}x`, `:!${c}x`, `:/${c}x`]);
  const { git, rifty } = await session(
    (r) => r,
    [...forms, ':/(x', ':::x'].flatMap((form) => [
      ['ls-files', '--', form],
      ['diff', '--name-only', 'HEAD', '--', form],
    ]),
  );
  const code = (said: unknown[]) => said.map((s) => (s as { code: number }).code);
  expect(code(rifty.said)).toEqual(code(git.said));
});

it('diff names an unknown range before `--` as git does: jest --changedSince shows it', async () => {
  const { git, rifty } = await session(
    (r) => r,
    ['nope...HEAD', 'HEAD..nope', 'HEAD...HEAD'].flatMap((range) => [
      ['diff', '--name-only', range, '--', '.'],
      ['diff', '--name-only', range, '--'],
      ['diff', '--name-only', range],
    ]),
  );
  expect(rifty.said).toEqual(git.said);
});

it('show of a commit that touches none of the paths prints nothing', async () => {
  const { git, rifty } = await session(
    (r) => r.write('root.js', 'tip').git('commit', '-qam', 'tip'),
    [
      ['show', '--name-only', '--format=%s', 'HEAD', '--', 'pkg'],
      ['show', '--name-only', '--format=%s', 'HEAD', '--', 'root.js'],
    ],
  );
  expect(rifty.said).toEqual(git.said);
});

it('git apply takes empty and executable files from the patch of rifty', async () => {
  const prepare = (r: Repo) =>
    r.write('empty gone', '').git('add', '-A').git('commit', '-qm', 'empty');
  const { rifty } = await session(
    (r) =>
      prepare(r)
        .git('rm', '-q', 'empty gone')
        .write('empty new', '')
        .write('run.sh', 'echo\n')
        .chmod('run.sh', 0o755)
        .git('add', '-A'),
    [['diff', '--cached']],
  );
  const patch = (rifty.said[0] as { out: string }).out;
  const applied = await session((r) => prepare(r).write('p', patch), [['apply', 'p']]);
  expect(applied.git.files).toEqual(expect.arrayContaining(['empty new ', 'run.sh* echo\n']));
  expect(applied.rifty).toEqual(applied.git);
});

it('a patch quotes a name with a tab, so that no other file is taken for it', async () => {
  const twins = (r: Repo) => r.write('file\ttab', 'initial\n').git('add', '-A');
  const { git, rifty } = await session(
    (r) => twins(r).git('commit', '-qm', 'twins').git('rm', '-q', 'file\ttab'),
    [['diff', '--cached']],
  );
  expect(rifty.said).toEqual(git.said);
  const patch = (rifty.said[0] as { out: string }).out;
  const applied = await session((r) => twins(r).write('p', patch), [['apply', 'p']]);
  expect(applied.git.said).toMatchObject([{ code: 0 }]);
  expect(applied.rifty.said).toMatchObject([
    { code: 128, err: expect.stringContaining('git.apply.path') },
  ]);
  expect(applied.rifty.files).toContain('file initial\n');
});

it('a submodule that became a file still answers to its name with a slash', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.git('init', '-q', 'sub').write('sub/f', 'x');
      new Repo(join(r.dir, 'sub')).git('add', 'f').git('commit', '-qm', 'sub');
      r.git('-c', 'advice.addEmbeddedRepo=false', 'add', 'sub').git('commit', '-qm', 'sub');
      r.rm('sub').write('sub', 'file').git('add', 'sub').git('commit', '-qm', 'file');
    },
    [['show', '--name-only', '--pretty=format:', 'HEAD', '--', 'sub/']],
  );
  expect(rifty.said).toEqual(git.said);
});

it('a deleted file of assume-unchanged is modified', async () => {
  const { git, rifty } = await session(
    (r) => r.git('update-index', '--assume-unchanged', 'gone').rm('gone'),
    [['ls-files', '-m']],
  );
  expect(rifty.said).toEqual(git.said);
});

it('git apply takes names as they are in the headers', async () => {
  // A space at the end, the prefixes of diff.mnemonicPrefix.
  const files = (r: Repo) => r.write('file ', 'initial\n').git('add', '-A');
  const made = await session(
    (r) =>
      files(r)
        .git('commit', '-qm', 'twins')
        .git('rm', '-q', 'file ')
        .write('pkg/empty', '')
        .write('pkg/full', 'full\n')
        .write('out side', 'no end')
        .git('add', '-A'),
    [
      ['-c', 'diff.mnemonicPrefix=true', 'diff', '--cached', '--', 'file ', 'pkg'],
      ['diff', '--cached'],
    ],
  );
  const [mnemonic, plain] = (made.git.said as { out: string }[]).map(({ out }) => out);
  const root = await session((r) => files(r).write('p', mnemonic ?? ''), [['apply', 'p']]);
  expect(root.git.files).toEqual(expect.arrayContaining(['pkg/empty ', 'file initial\n']));
  expect(root.rifty).toEqual(root.git);
  // From a directory git takes what is below it, and rifty must not stop at the rest.
  const below = await session((r) => files(r).write('p', plain ?? ''), [['apply', '../p']], 'pkg');
  expect(below.git.said).toMatchObject([{ code: 0 }]);
  expect(below.rifty).toEqual(below.git);
});

it.each(['', 'pkg'])('git apply takes a new file from a patch with CRLF, from /%s', async (cwd) => {
  const patchOf = async (change: (r: Repo) => unknown) => {
    const { git } = await session((r) => change(r), [['diff', '--cached', '--no-renames']]);
    return (git.said[0] as { out: string }).out.replaceAll('\n', '\r\n');
  };
  const apply = (patch: string) =>
    session((r) => r.write('p', patch), [['apply', cwd ? '../p' : 'p']], cwd);
  const full = await apply(
    await patchOf((r) =>
      r
        .write('pkg/full', 'full\n')
        .write('pkg/full too', 'full\n')
        .write('pkg/run.sh', 'echo\n')
        .chmod('pkg/run.sh', 0o755)
        .write('out side', 'full\n')
        .git('add', '-A'),
    ),
  );
  expect(full.git.files).toEqual(
    expect.arrayContaining(['pkg/full too full\r\n', 'pkg/run.sh* echo\r\n']),
  );
  // git also warns of the white space at the ends of the new lines.
  expect(full.git.said).toMatchObject([{ code: 0, err: expect.stringContaining('whitespace') }]);
  expect(full.rifty.said).toMatchObject([{ code: 0, out: '', err: '' }]);
  expect({ ...full.rifty, said: [] }).toEqual({ ...full.git, said: [] });

  // An empty file has its name in the first line alone, where git takes no CR.
  const empty = await apply(
    await patchOf((r) => r.write('pkg/full', 'full\n').write('pkg/empty', '').git('add', '-A')),
  );
  expect(empty.git.said).toMatchObject([{ code: 128, err: expect.stringContaining('filename') }]);
  expect(empty.rifty.said).toMatchObject([
    { code: 128, err: expect.stringContaining('git.apply.path') },
  ]);
  expect({ ...empty.rifty, said: [] }).toEqual({ ...empty.git, said: [] });
});

it('a hook picks staged files by a pattern, a filter and NUL ends', async () => {
  const long = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join('');
  const staged = (r: Repo) =>
    r
      .write('pkg/long.js', long)
      .write('app/moved.js', long.toUpperCase())
      .git('add', '-A')
      .git('commit', '-qm', 'long')
      .git('mv', 'pkg/long.js', 'pkg/longer.js')
      .git('mv', 'app/moved.js', 'pkg/moved.js')
      .git('rm', '-q', 'gone')
      .write('root.js', 'staged\n')
      .write('pkg/new one.js', 'new\n')
      .write('pkg/new.ts', 'new\n')
      .write('pkg/é.js', 'new\n')
      .git('add', '-A')
      .write('pkg/other.js', 'not staged\n')
      .write('untracked.js', 'new\n');
  const paths = [['*.js'], ['*.{js,ts}'], ['*.js', '*.ts'], ['pkg/*.js'], [':(glob)*.js']].concat([
    ['*.js', ':!pkg/new*'],
    [':(top)*.js'],
    ['pkg/'],
    [':/pkg/long*'],
    ['*.none'],
    [':!*.js'],
  ]);
  const lines = paths.flatMap((specs) =>
    ['ACM', 'ACMR', 'R', 'D', 'd', '*R'].flatMap((filter) =>
      [['--name-only', '-z'], ['--name-only'], ['--name-status', '-z']].map((how) => [
        'diff',
        '--cached',
        ...how,
        `--diff-filter=${filter}`,
        '--',
        ...specs,
      ]),
    ),
  );
  for (const cwd of ['', 'pkg']) {
    const { git, rifty } = await session(staged, lines, cwd);
    expect(rifty.said).toEqual(git.said);
    expect(git.said.filter((said) => (said as { out: string }).out)).not.toHaveLength(0);
  }
});

it('a pre-commit hook hands staged files of a pattern to a linter, and can stop the commit', async () => {
  const { git, rifty } = await session(
    (r) =>
      r
        .write(
          '.git/hooks/pre-commit',
          '#!/bin/sh\ngit diff --cached --name-only --diff-filter=ACM -z -- "*.js" | xargs -0 -r echo lint\n! git diff --cached --name-only -- "*.js" | grep bad\n',
        )
        .chmod('.git/hooks/pre-commit', 0o755)
        .write('pkg/two words.js', 'new\n')
        .write('pkg/b.txt', 'text')
        .git('add', '-A'),
    [
      ['commit', '-m', 'both'],
      ['mv', 'root.js', 'bad.js'],
      ['commit', '-m', 'stopped'],
    ],
  );
  expect(rifty).toEqual(git);
  expect(git.said).toMatchObject([{ code: 0 }, { code: 0 }, { code: 1 }]);
});

it('a submodule answers to its name with a slash among staged names', async () => {
  const { git, rifty } = await session(
    (r) => r.git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`),
    ['sub', 'sub/', 's*', ':!sub/', ':!sub', 'sub/*'].map((spec) => [
      'diff',
      '--cached',
      '--name-status',
      '--',
      spec,
    ]),
  );
  expect(rifty.said).toEqual(git.said);
});

it('a patch of patterned paths shows a change of mode', async () => {
  const { git, rifty } = await session(
    (r) => r.chmod('root.js', 0o755).chmod('tool', 0o755).git('add', '-A'),
    [
      ['diff', '--cached', '--', '*.js'],
      ['diff', '--cached', '--', ':!*.js'],
    ],
  );
  expect(rifty.said).toEqual(git.said);
});

it('each side of a comparison is picked on its own, a tree by the names of its directories', async () => {
  const specs = [
    ...['sub', 'sub/', ':(glob)sub/', 'sub/.', ':/sub/', ':!sub/', ':!sub', 'sub/*', ':!sub/*'],
    ...['app/[slug]/*.js', ':!app/[slug]/*.js', ':(glob,exclude)app/[slug]/*.js'],
  ];
  // Only the staged names of rifty pair a rename.
  const alone = ['-c', 'diff.renames=false', 'diff'];
  const lines = [...specs.map((spec) => [spec]), ['*.js', ':!app/[slug]/*.js']].flatMap((spec) => [
    ['diff', '--cached', '--name-status', '--', ...spec],
    ['diff', '--cached', '--name-only', '--diff-filter=ACM', '-z', '--', ...spec],
    [...alone, '--name-only', 'HEAD', '--', ...spec],
    [...alone, '--name-status', 'HEAD~1', 'HEAD', '--', ...spec],
    [...alone, '--numstat', 'HEAD', 'HEAD~1', '--', ...spec],
  ]);
  const submodule = (r: Repo) =>
    r.git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`);
  const file = (r: Repo) =>
    r.git('rm', '-q', '--cached', 'sub').write('sub', 'a').git('add', 'sub');
  const moved = (r: Repo) => r.git('mv', 'app/[slug]/foo.js', 'app/[slug]/new.js');
  const states: ((r: Repo) => unknown)[] = [
    (r) => file(submodule(r).git('commit', '-qm', 'one')),
    (r) => file(submodule(r).git('commit', '-qm', 'one')).git('commit', '-qm', 'two'),
    (r) => submodule(r.write('sub', 'a').git('add', 'sub').git('commit', '-qm', 'one').rm('sub')),
    (r) => moved(r.write('root.js', 'one').git('commit', '-qam', 'one')),
    (r) => moved(r).git('commit', '-qm', 'one').write('app/[slug]/new.js', 'two').git('add', '-A'),
  ];
  for (const state of states) {
    // The first comparison of two trees needs two commits.
    const { git, rifty } = await session(
      (r) => state(r.git('commit', '-q', '--allow-empty', '-m', 'none')),
      lines,
    );
    expect(rifty.said).toEqual(git.said);
  }
});

it('a dot at the top names nothing', async () => {
  const forms = [':/.', ':/./', ':(top).', ':(top)./', ':/', ':(top)', ':/./root.js'];
  for (const cwd of ['', 'pkg']) {
    const { git, rifty } = await session(
      (r) => r.write('root.js', 'staged').git('add', '-A').write('root.js', 'edited'),
      forms.flatMap((form) => [
        ['ls-files', '--', form],
        ['status', '--porcelain', '--', form],
        ['diff', '--name-only', '--', form],
        ['diff', '--cached', '--name-only', '--diff-filter=ACM', '--', form],
      ]),
      cwd,
    );
    expect(rifty.said).toEqual(git.said);
  }
});

it('a range of dots alone, and one of a commit without a parent', async () => {
  const { git, rifty } = await session(
    (r) => r.write('root.js', 'edited'),
    ['...', 'HEAD...', '...HEAD', 'HEAD~1..HEAD', 'HEAD^...HEAD'].flatMap((range) => [
      ['diff', '--name-only', range, '--', '.'],
      ['diff', '--name-only', range],
    ]),
  );
  expect(rifty.said).toEqual(git.said);
});

it('git apply takes one directory off a name, whatever its name', async () => {
  const change = (r: Repo) =>
    r.git('rm', '-q', 'file').write('pkg/a b', 'two\n').write('pkg/new one', '').git('add', '-A');
  for (const [src, dst] of [
    ['x', 'y'],
    ['old', 'new'],
    ['1', '2'],
    ['long name', 'b'],
  ]) {
    const made = await session(change, [
      ['diff', '--cached', '--no-renames', `--src-prefix=${src}/`, `--dst-prefix=${dst}/`],
    ]);
    const patch = (made.git.said[0] as { out: string }).out;
    // A file under the prefix is another one.
    const { git, rifty } = await session(
      (r) => r.write(`${src}/file`, 'initial\n').write('p', patch),
      [['apply', 'p']],
    );
    expect(git.files).toContain(`${src}/file initial\n`);
    expect(rifty).toEqual(git);
  }
});

it('git apply below a directory refuses what git cannot name outside of it', async () => {
  const made = await session(
    (r) => r.git('rm', '-q', 'pkg/src/a.js').write('empty name', '').git('add', '-A'),
    [['diff', '--cached', '--no-renames']],
  );
  const patch = (made.git.said[0] as { out: string }).out.replaceAll('\n', '\r\n');
  const { git, rifty } = await session(
    (r) => r.write('pkg/src/a.js', 'initial\r\n').write('p', patch),
    [['apply', '../p']],
    'pkg',
  );
  expect(git.said).toMatchObject([{ code: 128 }]);
  expect(rifty.said).toMatchObject([{ code: 128, err: expect.stringContaining('git.apply.path') }]);
  expect(rifty.files).toEqual(git.files);
});

/** One patch with the same text in each file it could be taken for. */
const applied = async (patch: string, cwd: string) => {
  const names = ['f', 'pkg/f', 'a/f', 'pkg/a/f', 'x/f', 'pkg/pkg/f', 'pkg/src/f'];
  const { git, rifty } = await session(
    (r) => {
      for (const name of names) r.write(name, 'x\n');
      r.write('p', patch);
    },
    [['apply', cwd ? '../p' : 'p']],
    cwd,
  );
  const [ours, theirs] = [rifty, git].map(({ said, files }) => ({
    code: (said[0] as { code: number }).code,
    changed: files.filter((file) => /z\n$|\bn\b/.test(file) && !file.startsWith('p ')),
    files,
  })) as [Taken, Taken];
  return { ours, theirs };
};
type Taken = { code: number; changed: string[]; files: string[] };
const edit = (one: string, two = one) => `--- ${one}\n+++ ${two}\n@@ -1 +1 @@\n-x\n+z\n`;
const withHead = (one: string, two: string) => `diff --git ${one} ${two}\n`;
const inGit = (name: string) =>
  `${withHead(`a/${name}`, `b/${name}`)}${edit(`a/${name}`, `b/${name}`)}`;
const made = (name: string) => `--- /dev/null\n+++ ${name}\n@@ -0,0 +1 @@\n+n\n`;

it.each([
  ['diff -u names files from the directory', edit('a/src/f', 'b/src/f'), 'pkg'],
  ['two files of diff -u', edit('a/f', 'b/f') + edit('a/a/f', 'b/a/f'), ''],
  ['two files of diff -u below', edit('a/f', 'b/f') + edit('a/a/f', 'b/a/f'), 'pkg'],
  ['diff -u after diff --git', inGit('pkg/f') + edit('a/a/f', 'b/a/f'), ''],
  ['diff -u after a file outside', inGit('f') + edit('a/a/f', 'b/a/f'), 'pkg'],
  ['a name without a directory', edit('f'), ''],
  ['a new name without a directory', made('n'), ''],
  ['another file outside', inGit('f') + inGit('pkg/f'), 'pkg'],
])('git apply takes the files git takes: %s', async (_, patch, cwd) => {
  const { ours, theirs } = await applied(patch, cwd);
  expect(theirs.code).toBe(0);
  expect(theirs.changed).not.toEqual([]);
  expect(ours).toEqual(theirs);
});

it.each([
  ['`.` in a name', `${withHead('a/./n', 'b/./n')}new file mode 100644\n`, ''],
  ['`..` in a name', `${withHead('a/../n', 'b/../n')}new file mode 100644\n`, ''],
  ['the repository of git', made('b/.git/hooks/n'), ''],
  ['no directory under diff --git', withHead('f', 'f') + edit('f'), ''],
  ['the same outside', withHead('f', 'f') + edit('f') + inGit('pkg/f'), 'pkg'],
  [
    'no patch in a file outside',
    `${withHead('a/f', 'b/f')}--- a/f\n+++ b/f\n${inGit('pkg/f')}`,
    'pkg',
  ],
  ['a deletion without a directory', '--- f\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n', ''],
])('git apply leaves a patch git refuses: %s', async (_, patch, cwd) => {
  const { ours, theirs } = await applied(patch, cwd);
  expect(theirs).toMatchObject({ code: 128, changed: [] });
  expect(ours).toEqual(theirs);
});

it.each([
  ['a name without a directory after one with it', edit('a/f', 'b/f') + made('n'), ''],
  ['diff --git after a name without a directory', made('n') + inGit('f'), ''],
  ['a name that begins with the directory', edit('a/pkg/f', 'b/pkg/f'), 'pkg'],
  ['another name than that of diff --git', withHead('a/f', 'b/f') + edit('a/a/f', 'b/a/f'), ''],
])('git apply refuses what git guesses: %s', async (_, patch, cwd) => {
  const { ours } = await applied(patch, cwd);
  expect(ours).toMatchObject({ code: 128, changed: [] });
});

it('git apply below a directory does not pass over a renamed file with a quoted name', async () => {
  const change = (r: Repo) =>
    r.write('pkg/имя', 'text\n').git('add', '-A').git('commit', '-qm', 'name');
  const made = await session(
    (r) => change(r).git('mv', 'pkg/имя', 'pkg/новое'),
    [['diff', '--cached']],
  );
  const patch = (made.git.said[0] as { out: string }).out;
  expect(patch).toContain('rename from "pkg/');
  const { git, rifty } = await session(
    (r) => change(r).write('p', patch),
    [['apply', '../p']],
    'pkg',
  );
  expect(git.files).toContain('pkg/новое text\n');
  expect(rifty.said).toMatchObject([{ code: 128, err: expect.stringContaining('git.apply.path') }]);
  expect(rifty.files).toContain('pkg/имя text\n');
});

it.each([
  [
    'a patch in the text of a broken one outside',
    `${withHead('a/f', 'b/f')}--- a/f\n+++ b/f\n@@ -1,9 +1,9 @@\n x\n\n${edit('a/src/f', 'b/src/f')}`,
    'pkg',
  ],
  ['a time after a space', made('b/n 2020-01-01 00:00:01.000000000 +0000'), ''],
  ['a date after a space', made('b/n 2020-01-01'), ''],
  [
    'a new submodule',
    `${withHead('a/n', 'b/n')}new file mode 160000\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+Subproject commit ${'1'.repeat(40)}\n`,
    '',
  ],
  [
    'a new link',
    `${withHead('a/n', 'b/n')}new file mode 120000\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+f\n`,
    '',
  ],
])('git apply writes nothing for %s', async (_, patch, cwd) => {
  const { ours } = await applied(patch, cwd);
  expect(ours).toMatchObject({ code: 128, changed: [] });
});

it('git apply keeps the bytes far from the change', async () => {
  const lines = Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join('');
  const text = (head: number[], last: string) =>
    Buffer.concat([Buffer.from([...head, 10]), Buffer.from(lines), Buffer.from(last)]);
  const heads = { bom: [0xef, 0xbb, 0xbf, 0x61], cp1251: [0xcf, 0xf0, 0xe8], utf8: [0xd0, 0x9f] };
  const write = (r: Repo, name: string, bytes: Buffer) => writeFileSync(join(r.dir, name), bytes);
  for (const [name, head] of Object.entries(heads)) {
    const start = (r: Repo) => write(r, name, text(head, 'one\n'));
    const patch =
      `${withHead(`a/${name}`, `b/${name}`)}--- a/${name}\n+++ b/${name}\n@@ -11,3 +11,3 @@\n line 9\n line 10\n line 11\n`
        .replace('-11,3 +11,3', '-12,3 +12,3')
        .replace(' line 9\n', '')
        .concat('-one\n+two\n');
    const { git, rifty } = await session(
      (r) => {
        start(r);
        r.git('add', '-A').write('p', patch);
      },
      [
        ['apply', 'p'],
        ['add', name],
      ],
    );
    expect(git.said).toMatchObject([{ code: 0 }, { code: 0 }]);
    if (name === 'cp1251') {
      expect(rifty.said[0]).toMatchObject({
        code: 128,
        err: expect.stringContaining('git.apply.'),
      });
      expect(rifty.index).toBe((await session(start, [['add', name]])).git.index);
    } else expect(rifty).toEqual(git);
  }
});

it('git apply refuses a patch that is not UTF-8', async () => {
  const patch = Buffer.concat([
    Buffer.from(made('b/n').replace('+n\n', '+')),
    Buffer.from([0xcf, 0xf0, 10]),
  ]);
  const { git, rifty } = await session(
    (r) => writeFileSync(join(r.dir, 'p'), patch),
    [['apply', 'p']],
  );
  expect(git.said).toMatchObject([{ code: 0 }]);
  expect(rifty.said).toMatchObject([{ code: 128, err: expect.stringContaining('git.apply.') }]);
  expect(rifty.files.filter((file) => file.startsWith('n '))).toEqual([]);
});

const HEAD = '--- a/x\n+++ b/x\n';
const counted = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}\n`).join('');
const appliedTo = (text: string | undefined, patch: string, cwd = '') =>
  session(
    (r) => (text === undefined ? r : r.write('x', text).write('pkg/x', text)).write('p', patch),
    [['apply', cwd ? '../p' : 'p']],
    cwd,
  );

it.each([
  ['after the line it names', 12, `${HEAD}@@ -12,0 +13 @@\n+new\n`],
  ['into an empty file', 0, `${HEAD}@@ -0,0 +1,2 @@\n+new\n+file\n`],
  ['at the beginning', 12, `${HEAD}@@ -1,2 +1,3 @@\n+new\n 1\n 2\n`],
  ['at the end', 12, `${HEAD}@@ -11,2 +11,3 @@\n 11\n 12\n+new\n`],
  ['with no context above', 12, `${HEAD}@@ -5,2 +5,2 @@\n-5\n+five\n 6\n`],
  ['a file of one line', 1, `${HEAD}@@ -1 +1 @@\n-1\n+one\n`],
  ['all of a file', 3, `${HEAD}@@ -1,3 +0,0 @@\n-1\n-2\n-3\n`],
  [
    'two hunks, the second moved by the first',
    12,
    `${HEAD}@@ -1,2 +1,4 @@\n 1\n+a\n+b\n 2\n@@ -8,3 +10,2 @@\n 8\n-9\n 10\n`,
  ],
])('git apply puts lines where git does: %s', async (_, lines, patch) => {
  const { git, rifty } = await appliedTo(counted(lines), patch);
  expect(git.said).toMatchObject([{ code: 0 }]);
  expect(git.files).not.toContain(`x ${counted(lines)}`);
  expect(rifty).toEqual(git);
});

it.each([
  ['a new file over another', `${HEAD}@@ -0,0 +1,2 @@\n+new\n+file\n`],
  ['the same with diff --git', `${withHead('a/x', 'b/x')}${HEAD}@@ -0,0 +1 @@\n+new\n`],
  ['no context at all', `${HEAD}@@ -5 +5 @@\n-5\n+five\n`],
  ['no context below', `${HEAD}@@ -3,3 +3,3 @@\n 3\n 4\n-5\n+five\n`],
  ['from line 1, but not there', `${HEAD}@@ -1,2 +1,2 @@\n-5\n+five\n 6\n`],
  ['other text', `${HEAD}@@ -5,2 +5,2 @@\n-five\n+5\n 6\n`],
  ['nothing', ''],
  ['empty lines', '\n\n'],
])('git apply leaves a file as git does: %s', async (_, patch) => {
  const { git, rifty } = await appliedTo(counted(12), patch);
  expect(git.files).toContain(`x ${counted(12)}`);
  expect((git.said[0] as { code: number }).code).not.toBe(0);
  expect(rifty).toEqual(git);
});

it.each([
  ['lines further down', `${HEAD}@@ -2,3 +2,3 @@\n 4\n-5\n+five\n 6\n`, ''],
  ['added lines without context, which git puts at the end', `${HEAD}@@ -5,0 +6 @@\n+new\n`, ''],
])('git apply refuses by name where git takes another place: %s', async (_, patch, cwd) => {
  const { git, rifty } = await appliedTo(counted(12), patch, cwd);
  expect(git.said).toMatchObject([{ code: 0 }]);
  expect(rifty.said).toMatchObject([
    { code: 128, err: expect.stringContaining('git.apply.offset') },
  ]);
  expect(rifty.files).toContain(`x ${counted(12)}`);
});

it.each([
  ['', `${HEAD}@@ -1,9 +1,3 @@\n 1\n-2\n+two\n 3\n`],
  [
    ' without a newline at its end',
    'new file mode 100644\n--- /dev/null\n+++ b/x\n@@ -0,1 +1,2 @@\n+one\n+two\n\\ No newline at end of file\n',
  ],
])('git apply stops at a broken hunk%s of a file outside too', async (_, hunk) => {
  const right = `${withHead('a/pkg/x', 'b/pkg/x')}--- a/pkg/x\n+++ b/pkg/x\n@@ -1,3 +1,3 @@\n 1\n-2\n+two\n 3\n`;
  const patch = `${withHead('a/x', 'b/x')}${hunk}${right}`;
  const { git, rifty } = await appliedTo(counted(12), patch, 'pkg');
  expect(git.said).toMatchObject([{ code: 128 }]);
  expect(rifty.said).toMatchObject([
    { code: 128, err: expect.stringContaining('git.apply.corrupt') },
  ]);
  expect(rifty.files).toEqual(git.files);
});

it.each([
  '1970-01-01 00:00:00.000000000 +0000',
  '1970-01-01 03:00:00 +0300',
  '1969-12-31 19:00:00.000000000 -0500',
  '1970-01-01 05:30:00.000000000 +0530',
  // Other times, as git reads them.
  '1970-01-01 00:00:00',
  '1970-01-01 01:00:00 +0000',
  '1969-12-31 23:00:00 +0000',
])('git apply takes the time of diff -N for no file: %s', async (time) => {
  const now = '2020-01-01 00:00:00.000000000 +0000';
  const gone = `--- a/x\t${now}\n+++ b/x\t${time}\n@@ -1,2 +0,0 @@\n-1\n-2\n`;
  const deleted = await appliedTo(counted(2), gone);
  expect(deleted.git.files).not.toContain(`x ${counted(2)}`);
  expect(deleted.rifty).toEqual(deleted.git);
  if (!/00 [+-]/.test(time) || /01:00:00|23:00:00/.test(time)) return;
  const made = `--- a/x\t${time}\n+++ b/x\t${now}\n@@ -0,0 +1 @@\n+new\n`;
  const created = await appliedTo(undefined, made);
  expect(created.git.files).toContain('x new\n');
  expect(created.rifty).toEqual(created.git);
});

it('diff in a conflict is refused by name, also as a patch', async () => {
  const side = (r: Repo, text: string) =>
    r.write('root.js', text).write('both', text).git('add', '-A').git('commit', '-qm', text.trim());
  const { git, rifty } = await session(
    (r) => {
      side(r.git('checkout', '-qb', 'other'), 'theirs\n').git('checkout', '-q', 'main');
      side(r, 'ours\n').fails('merge', 'other');
    },
    [
      ['diff'],
      ['diff', '--cached'],
      ['diff', '--', 'both'],
      ['diff', '--', 'pkg'],
      ['diff', '--cached', '--', 'pkg'],
      ['diff', '--name-only', 'HEAD'],
    ],
  );
  const refused = { code: 128, out: '', err: expect.stringContaining('git.diff.unmerged') };
  expect(rifty.said.slice(0, 3)).toMatchObject([refused, refused, refused]);
  expect(rifty.said.slice(3)).toEqual(git.said.slice(3));
});

const spaced = `${HEAD}@@ -1,2 +1,2 @@\n-1\n+one  \n 2\n`;
it.each(['fix', 'strip', 'error', 'error-all', 'bogus', 'Warn', ''])(
  'git apply does not pass over apply.whitespace = %j',
  async (value) => {
    const { git, rifty } = await session(
      (r) => r.git('config', 'apply.whitespace', value).write('x', counted(2)).write('p', spaced),
      [['apply', 'p']],
    );
    expect(git.files).not.toContain('x one  \n2\n');
    const known = /^(fix|strip|error|error-all)$/.test(value);
    if (known)
      expect(rifty.said).toMatchObject([
        { code: 128, out: '', err: expect.stringContaining('git.apply.whitespace') },
      ]);
    else expect(rifty.said).toEqual(git.said);
    expect(rifty.files).toContain(`x ${counted(2)}`);
  },
);

it.each(['warn', 'nowarn'])('git apply applies with apply.whitespace = %s', async (value) => {
  const { git, rifty } = await session(
    (r) => r.git('config', 'apply.whitespace', value).write('x', counted(2)).write('p', spaced),
    [
      ['apply', 'p'],
      ['-c', `apply.whitespace=${value}`, 'apply', 'p'],
    ],
  );
  expect(git.files).toContain('x one  \n2\n');
  expect(rifty.said).toMatchObject([{ code: 0 }, { code: 1 }]);
  expect(rifty.files).toEqual(git.files);
});

it.each([
  [
    'a hunk without a change',
    counted(4),
    `${HEAD}@@ -1,2 +1,2 @@\n 1\n 2\n@@ -3,2 +3,2 @@\n-3\n+N\n 4\n`,
  ],
  ['an empty hunk that deletes', '', '--- a/x\n+++ /dev/null\n@@ -0,0 +0,0 @@\n'],
])('git apply stops at %s', async (_, text, patch) => {
  const { git, rifty } = await appliedTo(text, patch);
  expect(git.said).toMatchObject([{ code: 128 }]);
  expect(rifty.said).toMatchObject([
    { code: 128, err: expect.stringContaining('git.apply.corrupt') },
  ]);
  expect(rifty.files).toEqual(git.files);
});

it.each([
  ['with CR at the end', '1\r\n2\r\n', '1970-01-01 00:00:00 +0000', '\r\n'],
  ['of 60 minutes', counted(2), '1970-01-01 01:60:00 +0200', '\n'],
  ['of a zone of 60 minutes', counted(2), '1970-01-01 01:00:00 +0060', '\n'],
])('git apply takes no time 0 from one %s', async (_, text, time, end) => {
  const patch = `--- a/x\t2020-01-01 00:00:00 +0000\n+++ b/x\t${time}\n@@ -1,2 +0,0 @@\n-1\n-2\n`;
  const { git, rifty } = await appliedTo(text, patch.replaceAll('\n', end));
  expect(git.said).toMatchObject([{ code: 0 }]);
  expect(git.files).toContain('x ');
  expect(rifty).toEqual(git);
});

it.each(['true', 'false'])(
  'a change of mode alone by patterns, core.fileMode %s',
  async (track) => {
    const { git, rifty } = await session(
      (r) =>
        r
          .git('config', 'core.fileMode', track)
          .chmod('root.js', 0o755)
          .chmod('pkg/other.js', 0o755)
          .chmod('tool', 0o755)
          .write('pkg/src/a.js', 'edited\n')
          .chmod('pkg/src/a.js', 0o755),
      [['*.js'], [':!*.js'], ['pkg/'], ['root.js', 'tool']].flatMap((specs) => [
        ['diff', '--', ...specs],
        ['diff', '--name-status', 'HEAD', '--', ...specs],
        ['diff', '--stat', '--', ...specs],
        ['status', '--porcelain', '--', ...specs],
        ['ls-files', '-m', '--', ...specs],
      ]),
    );
    // An edit has no `index` line in rifty.
    const said = (all: unknown[]) =>
      all.map((s) =>
        JSON.stringify(s)
          .replace(/index \w+\.\.\w+( \d+)?\\n/g, '')
          .replace(/@@ [^@]* @@/g, '@@'),
      );
    expect(said(rifty.said)).toEqual(said(git.said));
  },
);

it.each(['true', 'false'])('a file in place of a link, core.symlinks %s', async (links) => {
  for (const text of ['root.js', 'another']) {
    const { git, rifty } = await session(
      (r) => r.git('config', 'core.symlinks', links).rm('link').write('link', text),
      [
        ['diff', '--name-only', '--', 'l*'],
        ['diff', '--name-only', 'HEAD', '--', 'l*'],
        ['ls-files', '-m', '--', 'l*'],
      ],
    );
    expect(rifty.said).toEqual(git.said);
  }
});

it('log picks commits by a filter and a submodule, and refuses a pattern by name', async () => {
  const link = (r: Repo, id: string) =>
    r.git('update-index', '--add', '--cacheinfo', `160000,${id.repeat(40)},sub`);
  const { git, rifty } = await session(
    (r) => {
      link(r, '1').git('commit', '-qm', 'one');
      link(r, '2').git('commit', '-qm', 'two');
      r.git('rm', '-q', '--cached', 'sub')
        .write('sub', 'a')
        .git('add', 'sub')
        .git('commit', '-qm', 'file');
    },
    ['A', 'M', 'D', 'T', 'ACM'].flatMap((filter) =>
      ['sub/', 'sub', 'pkg'].map((spec) => [
        'log',
        '--format=%s',
        '--name-status',
        `--diff-filter=${filter}`,
        '--',
        spec,
      ]),
    ),
  );
  expect(rifty.said).toEqual(git.said);
  const pattern = await session((r) => r, [['log', '--diff-filter=A', '--', '*.js']]);
  expect(pattern.rifty.said).toMatchObject([
    { code: 128, out: '', err: expect.stringContaining('git.log.glob-pathspec') },
  ]);
});
