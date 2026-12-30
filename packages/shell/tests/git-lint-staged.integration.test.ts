import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { Repo, base, session } from './_host-git.ts';

beforeAll(() => {
  new Repo(base)
    .mkdir('.')
    .git('init', '-qb', 'main')
    .write('x', 'base\n')
    .git('add', 'x')
    .git('commit', '-qm', 'base');
});

it.each([
  ['equal distances', 'x\na\nx\na\nx\n', '@@ -3 +3 @@\n-a\n+b\n'],
  ['moved twice', 'p\nx\na\nb\nc\n', '@@ -2 +2 @@\n-a\n+A\n@@ -4 +4 @@\n-c\n+C\n'],
  [
    'no LF with trailing space',
    'a \t\r\nrest\n',
    '@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n',
  ],
  ['recount', 'a\nb\n', '@@ -1,2 +1,1 @@\n-a\n+b\n'],
  ['CRLF error', 'c\r\n', '@@ -1 +1 @@\n-a\r\n+b\r\n'],
])('git apply -v --recount --unidiff-zero, %s', async (_, text, hunks) => {
  const { git, rifty } = await session(
    (r) => r.write('x', text).write('p', `--- a/x\n+++ b/x\n${hunks}`),
    [['apply', '-v', '--recount', '--unidiff-zero', '--whitespace=nowarn', 'p']],
  );
  expect(rifty).toEqual(git);
});

it.each([
  [
    'the file has got its last LF',
    'a\nb\n',
    '@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+B\n',
  ],
  ['a file of one line', 'a\n', '@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n'],
  [
    'only the context has no LF',
    'a\nb\n',
    '@@ -1,2 +1,2 @@\n-a\n+A\n b\n\\ No newline at end of file\n',
  ],
])('git apply -v --recount at the end of the file, %s', async (_, text, hunks) => {
  const { git, rifty } = await session(
    (r) => r.write('x', text).write('p', `--- a/x\n+++ b/x\n${hunks}`),
    [['apply', '-v', '--recount', '--whitespace=nowarn', 'p']],
  );
  expect(rifty).toEqual(git);
});

it.each([
  ['a link', 'l', '100644', ' 100644'],
  ['a link, no mode told', 'l', '', ''],
  ['a file beyond a link', 'z/f', '100644', ' 100644'],
  ['no file beyond a link', 'z/none', '100644', ' 100644'],
])('git apply -v writes through no link: %s', async (_, path, deleted, mode) => {
  const change = `diff --git a/${path} b/${path}\nindex df967b9..3e75765${mode}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-base\n+new\n`;
  const create = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+new\n`;
  const remove = `diff --git a/${path} b/${path}\ndeleted file mode 100644\n--- a/${path}\n+++ /dev/null\n@@ -1 +0,0 @@\n-base\n`;
  const { git, rifty } = await session(
    (r) =>
      r
        .write('real/f', 'base\n')
        .link('real', 'z')
        .link('x', 'l')
        .write('p1', change)
        .write('p2', create)
        .write('p3', deleted ? remove : change),
    ['p1', 'p2', 'p3'].map((p) => ['apply', '-v', p]),
  );
  expect(git.said).toMatchObject([{ code: 1 }, { code: 1 }, { code: 1 }]);
  expect(rifty).toEqual(git);
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const stagePng = (r: Repo, rules: string) => {
  writeFileSync(join(r.dir, 'a.png'), PNG);
  return r.write('.gitattributes', `${rules}\n`).git('add', '-A').write('x', '2\n');
};
it.each([
  '* text=auto',
  '* text=auto eol=lf\n*.png binary',
  '* text\n*.png -text',
  '*.png -text\n* eol=lf',
])('a staged PNG goes through with %s', async (rules) => {
  const { git, rifty } = await session(
    (r) => stagePng(r, rules),
    [['diff', '--staged', '--diff-filter=ACMR', '--raw', '-z']],
  );
  expect(git.said).toMatchObject([{ code: 0 }]);
  expect(rifty).toEqual(git);
});
it.each([
  ['git would convert the PNG', '*.png binary\n* text', 'false'],
  ['the case of a name is ignored', 'X ident', 'true'],
])('refuses where %s', async (_, rules, ignoreCase) => {
  const { rifty } = await session(
    (r) => stagePng(r.git('config', 'core.ignorecase', ignoreCase), rules),
    [['diff', '--staged', '--raw', '-z']],
  );
  expect(rifty.said).toMatchObject([{ code: 128, err: expect.stringContaining('git.diff.raw') }]);
});

it.each([
  '* text eol=lf',
  '*.js filter=lfs\n*.png binary\nx -text',
  '* linguist-generated export-ignore whitespace',
  'x -diff merge=ours',
  'x diff=custom',
  'x -diff -merge',
  'x binary',
  'x -diff\nx diff',
  'x unknown',
  '[attr]mine -diff\n"x" mine',
  'x ident\nx -ident',
  'x -diff\nsrc/ diff\nx/ diff',
])('raw staged paths and recovery with %s', async (rules) => {
  const { git, rifty } = await session(
    (r) =>
      r.write('.gitattributes', `${rules}\n`).write('x', '1\n').git('add', 'x').write('x', '2\n'),
    [
      [
        '-c',
        'submodule.recurse=false',
        'diff',
        '--staged',
        '--ita-visible-in-index',
        '--raw',
        '-z',
      ],
      ['diff', '--binary', '--output', 'p', '--', 'x'],
      ['checkout', '--', 'x'],
      ['apply', '-v', '--recount', '--whitespace=nowarn', 'p'],
    ],
  );
  expect(git.files).toContain('x 2\n');
  // zlib may pack the same bytes otherwise.
  const unpacked = (files: string[]) => files.map((f) => f.replace(/^(literal \d+\n).+$/gm, '$1'));
  expect({ ...rifty, files: unpacked(rifty.files) }).toEqual({
    ...git,
    files: unpacked(git.files),
  });
});
it('a line of a file with -diff comes back to its place or not at all', async () => {
  const lines = (...all: string[]) => `${all.join('\n')}\n`;
  const { git, rifty } = await session(
    (r) =>
      r
        .write('.gitattributes', 'x -diff\n')
        .write('x', lines('', '', 'a', 'b', 'c', 'd'))
        .git('add', 'x')
        .write('x', lines('', '', 'a', 'b', 'local', 'c', 'd'))
        .write('f', lines('a', 'b', 'c', 'd'))
        .git('add', 'f'),
    [
      ['diff', '--binary', '--unified=0', '--output', '.git/p', '--', 'x'],
      ['rm', '-f', 'x'],
      ['mv', 'f', 'x'],
      ['apply', '-v', '--whitespace=nowarn', '--recount', '--unidiff-zero', '.git/p'],
    ],
  );
  expect(rifty).toEqual(git);
});
it.each([
  ['pages/[id].js', 'pages/i.js'],
  ['a*b', 'x'],
  ['a\\b', 'x'],
])('refuses a partial %s, a pattern too, before any edits can be hidden', async (name, other) => {
  const { rifty } = await session(
    (r) => r.write(name, '1\n').write(other, '1\n').git('add', '-A').write(name, '2\n'),
    [['diff', '--staged', '--raw', '-z']],
  );
  expect(rifty.said).toMatchObject([
    { code: 128, out: '', err: expect.stringContaining('.glob-pathspec') },
  ]);
});
it('goes on with pages/[id].js beside pages/i.js, also one that the task makes', async () => {
  const { git, rifty } = await session(
    (r) => r.write('pages/[id].js', '1\n').git('add', '-A').write('pages/i.js', '1\n'),
    [
      ['diff', '--staged', '--raw', '-z'],
      ['add', '--', 'pages/[id].js'],
      ['diff', '--staged', '--raw', '-z'],
    ],
  );
  expect(rifty).toEqual(git);
});
it('a deleted pages/[id].js beside pages/i.js stops nothing', async () => {
  const { git, rifty } = await session(
    (r) =>
      r
        .write('pages/[id].js', '1\n')
        .write('pages/i.js', '1\n')
        .git('add', '-A')
        .git('commit', '-qm', 'pages')
        .rm('pages/[id].js')
        .git('add', '-A')
        .write('x', '2\n'),
    [['diff', '--diff-filter=ACMR', '--staged', '--raw', '-z']],
  );
  expect(rifty).toEqual(git);
});
it.each([
  ['CRLF', '* text', 128],
  ['crlf', '* text=auto', 128],
  ['crlf', '* text eol=lf', 0],
  ['crlf', '* -text', 0],
])('core.eol %s with %s', async (eol, rules, code) => {
  const { git, rifty } = await session(
    (r) =>
      r
        .git('config', 'core.eol', eol)
        .write('.gitattributes', `${rules}\n`)
        .git('add', '-A')
        .write('x', '2\n'),
    [['diff', '--staged', '--raw', '-z']],
  );
  if (code) expect(rifty.said).toMatchObject([{ code, out: '' }]);
  else expect(rifty).toEqual(git);
});
it('a local pages/[id].js beside pages/i.js, not staged, stops nothing', async () => {
  const { git, rifty } = await session(
    (r) =>
      r
        .write('pages/[id].js', '1\n')
        .write('pages/i.js', '1\n')
        .git('add', '-A')
        .git('commit', '-qm', 'pages')
        .write('pages/[id].js', '2\n')
        .write('x', '1\n')
        .git('add', 'x')
        .write('x', '2\n'),
    [['diff', '--staged', '--raw', '-z']],
  );
  expect(rifty).toEqual(git);
});
it('a rule of the index beside a local one below it', async () => {
  const { rifty } = await session(
    (r) =>
      r
        .write('.gitattributes', '*.js -ident\n')
        .write('sub/.gitattributes', '*.js -ident\n')
        .write('sub/a.js', '1\n')
        .git('add', '-A')
        .git('commit', '-qm', 'rules')
        .write('.gitattributes', '*.js ident\n')
        .write('sub/a.js', '2\n')
        .git('add', '-A')
        .write('.gitattributes', '# local\n')
        .write('sub/.gitattributes', '# local\n')
        .write('sub/a.js', '3\n'),
    [['diff', '--staged', '--raw', '-z']],
  );
  expect(rifty.said).toMatchObject([{ code: 128, out: '' }]);
});
it('the rules in the index count too: they stand while the edits are hidden', async () => {
  const rules = (inIndex: string, onDisk: string) => (r: Repo) =>
    r
      .write('.gitattributes', `${inIndex}\n`)
      .write('x', '1\n')
      .git('add', '-A')
      .write('x', '2\n')
      .write('.gitattributes', `${onDisk}\n`);
  const raw = ['diff', '--staged', '--raw', '-z'];
  const hidden = await session(rules('x ident', '# none'), [raw]);
  expect(hidden.rifty.said).toMatchObject([
    { code: 128, out: '', err: expect.stringContaining('git.diff.raw') },
  ]);
  const { git, rifty } = await session(rules('"a b.js" -diff', '# none'), [
    raw,
    ['restore', '--worktree', '--', '.gitattributes', 'x'],
    ['diff', '--binary', '--raw', '--patch', '-z', '--no-renames', '--no-textconv'],
  ]);
  expect(rifty).toEqual(git);
});

// Next.js, SvelteKit, Nuxt and Remix name files so. The calls of lint-staged 16.4.0 and 17.7.1.
const ROUTES = [
  'app/(group)/page.tsx',
  'app/@modal/(.)photo/[id]/page.tsx',
  'app/[[...rest]]/page.tsx',
  'app/[slug]/page.tsx',
  'app/[user-id]/page.tsx',
  'pages/[...slug].js',
  'pages/[id].js',
  'routes/$id.tsx',
  'routes/[[lang=lang]]/+page.svelte',
  'src/@types/x.d.ts',
];
it.each([
  [16, ['--unified=0'], ['checkout', '--force', '--'], ['--unidiff-zero']],
  [17, [], ['restore', '--worktree', '--'], []],
])('the calls of lint-staged %i on the files of routes', async (_, context, hide, zero) => {
  const text = (first: string, last: string) => `${first}\n${'x\n'.repeat(9)}${last}\n`;
  const { git, rifty } = await session(
    (r) => {
      for (const name of ROUTES) r.write(name, text('one', 'end'));
      r.git('add', '-A').git('commit', '-qm', 'routes');
      for (const name of ROUTES) r.write(name, text('two', 'end'));
      r.git('add', '-A');
      for (const name of ROUTES) r.write(name, text('two', name));
    },
    [
      ['diff', '--diff-filter=ACMR', '--staged', '--raw', '-z'],
      ['status', '-z'],
      ['diff', '--binary', ...context, '--patch', '--output', '.git/p', '--', ...ROUTES],
      ['stash', 'create'],
      [...hide, ...ROUTES],
      ['add', '--', ...ROUTES],
      ['apply', '-v', '--whitespace=nowarn', '--recount', ...zero, '.git/p'],
    ],
  );
  expect(git.said).toMatchObject(Array(7).fill({ code: 0 }));
  expect(git.files).toContain(`pages/[id].js ${text('two', 'pages/[id].js')}`);
  // `stash create` prints a commit of its own time.
  const timeless = (said: unknown[]) =>
    said.map((one, at) => (at === 3 ? { ...(one as object), out: 'oid' } : one));
  expect({ ...rifty, said: timeless(rifty.said) }).toEqual({ ...git, said: timeless(git.said) });
});
it('diff --patch names a binary file that changed, appeared or went', async () => {
  const { git, rifty } = await session(
    (r) => {
      const put = (name: string, ...bytes: number[]) =>
        writeFileSync(join(r.dir, name), Buffer.from(bytes));
      put('a b', 0, 1);
      put('gone', 0, 2);
      r.git('add', '-A');
      put('a b', 0, 3);
      r.rm('gone').write('x', '2\n');
    },
    [['diff', '--patch', '--unified=0']],
  );
  expect(git.said).toMatchObject([{ code: 0, out: expect.stringContaining('Binary files') }]);
  expect(rifty).toEqual(git);
});
it.each([
  '* text',
  'x working-tree-encoding=UTF-16',
  '* filter=lfs',
  '* ident',
  '* eol=crlf',
  '[attr]special ident\nx special',
  'x crlf',
])('rejects %s before any edits can be hidden', async (rules) => {
  const { rifty } = await session(
    (r) =>
      r.write('x', '1\n').git('add', 'x').write('x', '2\r\n').write('.gitattributes', `${rules}\n`),
    [['diff', '--staged', '--raw', '-z']],
  );
  expect(rifty.said).toMatchObject([{ code: 128, err: expect.stringContaining('git.diff.raw') }]);
  expect(rifty.files).toContain('x 2\r\n');
});
it('restores a binary file staged and then changed again', async () => {
  const { git, rifty } = await session(
    (r) => {
      writeFileSync(join(r.dir, 'x'), Buffer.from([0, 1, 2]));
      r.git('add', 'x');
      writeFileSync(join(r.dir, 'x'), Buffer.from([0, 2, 255]));
    },
    [
      ['diff', '--binary', '--output', '.git/p'],
      ['checkout', '--', 'x'],
      ['apply', '-v', '.git/p'],
      ['add', 'x'],
    ],
  );
  expect(git.said).toMatchObject([{ code: 0 }, { code: 0 }, { code: 0 }, { code: 0 }]);
  expect(rifty).toEqual(git);
});
