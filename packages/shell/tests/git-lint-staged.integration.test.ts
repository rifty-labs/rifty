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
  '* text eol=lf',
  '*.js filter=lfs\n*.png binary\nx -text',
  '* linguist-generated export-ignore whitespace',
  'x -diff merge=ours',
  'x diff=custom',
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
  if (rules.includes('-diff')) {
    // Git honors -diff for the intermediate patch. Both encodings restore the same bytes.
    expect(git.files).toContainEqual(expect.stringContaining('GIT binary patch'));
    expect(rifty.files).toContainEqual(expect.stringContaining('@@ -1 +1 @@'));
    const result = (files: string[]) => files.filter((path) => !path.startsWith('p '));
    expect({ ...rifty, files: result(rifty.files) }).toEqual({ ...git, files: result(git.files) });
  } else expect(rifty).toEqual(git);
});
it.each([
  '* text',
  'x working-tree-encoding=UTF-16',
  '* filter=lfs',
  '* ident',
  '* eol=crlf',
  '[attr]special ident',
  'x unknown',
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
