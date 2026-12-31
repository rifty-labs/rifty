/**
 * `git apply` of a patch cut short, and of one with blank lines (LF, CRLF), beside git 2.53. A line
 * without its LF is no line of a hunk, nor of a header; a blank line ends a patch.
 */
import { beforeAll, expect, it } from 'vitest';
import { Repo, base, session } from './_host-git.ts';

beforeAll(() => {
  new Repo(base).mkdir('.').git('init', '-qb', 'main');
});

async function apply(files: Record<string, string>, patch: string) {
  return session(
    (r) => {
      for (const [path, text] of Object.entries(files)) r.write(path, text);
      r.write('p', patch);
    },
    [['apply', 'p']],
  );
}

/** What git does, or, where git applies nothing, a refusal with the same code. */
async function asGit(files: Record<string, string>, patch: string, code: number) {
  const { git, rifty } = await apply(files, patch);
  expect(git.said[0]).toMatchObject({ code });
  if (code === 0) expect(rifty).toEqual(git);
  else {
    expect(rifty.said[0]).toMatchObject({ code });
    expect(rifty.files).toEqual(git.files);
    expect(rifty.index).toEqual(git.index);
  }
}

const del =
  'diff --git a/d b/d\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/d\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n';
const edit =
  'diff --git a/f b/f\nindex 1111111..2222222 100644\n--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n one\n-old\n+incomplete line\n three\n';
const last =
  'diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,3 +1,2 @@\n one\n-old\n-three\n+incomplete line\n';
const files = { d: 'gone\n', f: 'one\nold\nthree\n' };
const at = (text: string, part: string, more = 0) => text.slice(0, text.indexOf(part) + more);

it.each([
  ['inside the last added line', del + at(last, 'incomple', 8), 128],
  ['before the LF of the last added line', (del + last).slice(0, -1), 128],
  ['inside the last line of context', (del + edit).slice(0, -3), 128],
  ['inside a removed line', del + at(edit, '-old', 2), 128],
  ['inside a hunk header', del + at(edit, '@@ -1,3', 9), 128],
  ['after `+++ `', del + at(edit, '+++ ', 4), 128],
  ['before the LF of the last line of context', (del + edit).slice(0, -1), 128],
  ['in the `index` line of a later file', `${del}diff --git a/f b/f\nindex 111`, 0],
  [
    'in the `index` line of a new file',
    `${del}diff --git a/n b/n\nnew file mode 100644\nindex 0`,
    0,
  ],
  ['after a later `diff --git` line', `${del}diff --git a/f b/f`, 0],
  ['in a later `diff --git` line', `${del}diff --git a/f b/`, 0],
  ['after the LF of a later `diff --git` line', `${del}diff --git a/f b/f\n`, 0],
])('a patch cut %s does as git does', async (_, patch, code) => {
  await asGit(files, patch, code);
});

it('the patches cut above apply when whole', async () => {
  for (const patch of [del + edit, del + last]) await asGit(files, patch, 0);
});

it.each([
  ['empty', '', 128],
  ['not empty', 'data\n', 128],
])('a deletion of an %s file cut after its mode does as git does', async (_, text, code) => {
  await asGit({ e: text }, 'diff --git a/e b/e\ndeleted file mode 100644', code);
});

const bare = (text: string) => text.replace(/^(diff|index).*\n/gm, '');

it.each([
  ['the numbers of', '@@ -1,'],
  ['the end of', '@@ -1 +1 @@'],
])('a patch of `diff -u` cut in %s a hunk header after a blank line stops', async (_, cut) => {
  const y = `--- a/y\n+++ b/y\n${cut}`;
  for (const blank of ['\n', '\r\n'])
    await asGit({ f: 'one\nold\nthree\n', y: 'a\n' }, `${bare(edit)}${blank}${y}`, 128);
});

const crlf = (text: string) => text.replaceAll('\n', '\r\n');
const x =
  'diff --git a/x b/x\nindex 1111111..2222222 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n';
const y = x.replaceAll('/x', '/y');
const xy = { x: 'a\r\n', y: 'a\r\n' };
const twoHunks = (blank: string) =>
  `diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n-one\n+ONE\n old\n${blank}@@ -3 +3 @@\n-three\n+THREE\n`;

it.each([
  ['a CRLF blank line between CRLF files', `${crlf(x)}\r\n${crlf(y)}`, xy, 0],
  ['CRLF and LF blank lines between CRLF files', `${crlf(x)}\r\n\n\r\n${crlf(y)}`, xy, 0],
  ['a CRLF blank line after the last CRLF file', `${crlf(x)}\r\n`, xy, 0],
  ['a CRLF blank line after an LF patch', `${x}\r\n`, { x: 'a\n' }, 0],
  ['an LF blank line after an LF patch', `${x}\n`, { x: 'a\n' }, 0],
  ['a CR after the last LF', `${x}\r`, { x: 'a\n' }, 0],
  ['a CRLF blank line before the first file', `\r\n${x}`, { x: 'a\n' }, 0],
  ['a CRLF blank line after `diff --git`', x.replace('\n', '\n\r\n'), { x: 'a\n' }, 0],
  ['an LF blank line after `diff --git`', x.replace('\n', '\n\n'), { x: 'a\n' }, 0],
  ['a CRLF blank line after a CRLF `diff --git`', crlf(x).replace('\n', '\n\r\n'), xy, 128],
  [
    'a CRLF blank line after the last, CRLF `diff --git`',
    `${crlf(x)}diff --git a/y b/y\r\n\r\n`,
    xy,
    0,
  ],
  ['a CRLF blank line between hunks', twoHunks('\r\n'), files, 128],
  ['an LF blank line between hunks', twoHunks('\n'), files, 128],
  ['a CRLF blank line before a hunk', x.replace('@@', '\r\n@@'), { x: 'a\n' }, 128],
  ['an LF blank line after `index`', x.replace('--- ', '\n--- '), { x: 'a\n' }, 128],
  ['a CRLF blank line inside a hunk', edit.replace(' one\n', ' one\n\r\n'), files, 128],
])('a patch with %s does as git does', async (_, patch, before, code) => {
  await asGit(before, patch, code);
});

const lone = 'diff --git a/q b/q\n';
const made =
  'diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+new\n';

// git keeps the names of a `diff --git` line without a header for the patch after it.
it.each([
  ['an edit', x],
  ['a new file', made],
  ['a deletion', del],
])('a `diff --git` line alone before %s of `diff --git` stops the patch', async (_, next) => {
  for (const blank of ['', '\n', '\r\n', '\njunk\n'])
    await asGit({ x: 'a\n', y: 'a\n', d: 'gone\n' }, y + lone + blank + next, 128);
});

/** The same below `s`, where git reads the whole patch, also what it leaves out. */
const below = 'diff --git a/s/x b/s/x\n--- a/s/x\n+++ b/s/x\n@@ -1 +1 @@\n-a\n+b\n';
const mode = 'diff --git a/y b/y\nold mode 100644\nnew mode 100755\n--- a/y\n+++ b/y\n';

const end = '\\ No newline at end of file\n';
const moved = (one: string, two: string, how = 'rename') =>
  `diff --git a/y b/z\nsimilarity index 100%\n${how} ${one}\nrename ${two}\n`;

const movedEdit = moved('from y', 'to z');
/** As `diff.suppressBlankEmpty` and editors write it: without its space. */
const emptyLine = (header: string) =>
  `${header.includes('+++') ? header : `${header}--- a/y\n+++ b/z\n`}@@ -1,2 +1,2 @@\n-a\n+b\n\n`;

it.each([
  ['cut in `+++ ` of a file', `${below}${at(y, '+++ ', 7)}`, 128],
  ['cut after the `index` line of a file', `${below}${at(y, '--- ')}`, 128],
  ['cut after `old mode` of a file', `${below}${at(mode, 'new')}`, 128],
  ['cut in a hunk of a file of another mode', `${below}${mode}@@ -1 +1 @@\n-a\n+`, 128],
  ['cut after `--- ` of a file of another mode', `${below}${at(mode, '+++ ')}`, 128],
  ['with a mode that is none of a file', `${below}${mode.replace('100644', '999999')}`, 128],
  ['with `new mode` alone of a file', `${below}diff --git a/y b/y\nnew mode 100755\n`, 128],
  ['with `rename to` alone of a file', `${below}diff --git a/y b/z\nrename to z\n`, 128],
  [
    'with a short `\\` line in the hunk of a file',
    `${below}${y.replace('-a\n', '-a\n\\ No\n')}`,
    128,
  ],
  ['with an empty line of context in a file of another mode', below + emptyLine(mode), 0],
  ['with an empty line of context in a file moved', below + emptyLine(movedEdit), 0],
  [
    'with a move and a new file in one of a file',
    `${below}${movedEdit}new file mode 100644\n`,
    128,
  ],
  ['with a move without a name of a file', `${below}${moved('from ', 'to z')}`, 128],
  ['with `+++ ` alone of a file of another mode', `${below}${at(mode, '---')}+++ b/y\n`, 128],
  ['with two names it is moved from of a file', `${below}${moved('from y', 'from z')}`, 128],
  ['with half a copy, half a move of a file', `${below}${moved('from y', 'to z', 'copy')}`, 128],
  ['with a hunk without names of a file', `${below}${at(mode, '---')}@@ -1 +1 @@\n-q\n`, 128],
  ['with one mode twice of a file', `${below}${mode.replace('755', '644')}`, 128],
  ['with a new file of old lines', below + made.replace('-0,0 +1 @@', '-1 +1 @@\n-old'), 128],
  ['with a deletion that leaves lines', below + del.replace('+0,0 @@', '+1 @@\n+new'), 128],
  ['with a new file deleted', `${below}${at(made, '---')}deleted file mode 100644\n`, 128],
  ['with two `\\` lines in the hunk of a file', below + y.replace('+b', `${end}${end}+b`), 128],
  ['that ends in a signature after a file', `${below}${at(mode, '---')}-- \n2.53.0\n\n`, 0],
  ['with a blank line in the hunk of a file', `${below}${y.replace('-a\n', '-a\n\n')}`, 128],
  ['whole, of a file', `${below}${y}`, 0],
  ['cut after `diff --git` of a file', `${below}${at(y, 'index')}`, 0],
  ['with a blank line after `diff --git` of a file', y.replace('\n', '\n\n') + below, 0],
])('a patch %s outside of the directory does as git does', async (_, patch, code) => {
  const { git, rifty } = await session(
    (r) => r.write('s/x', 'a\n').write('s/y', 'a\n').write('y', 'a\n').write('p', patch),
    [['apply', '../p']],
    's',
  );
  expect(git.said[0]).toMatchObject({ code });
  expect(rifty.said[0]).toMatchObject({ code });
  expect(rifty.files).toEqual(git.files);
});

it.each([
  ['in the middle', '@@ -1,4 +1,4 @@\n one\n\n-old\n+new\n three\n', 0],
  ['at the end', '@@ -1,2 +1,2 @@\n-one\n+ONE\n\n', 0],
  ['as the last one, cut before its LF', '@@ -1,2 +1,2 @@\n-one\n+ONE\n', 128],
])('a hunk with an empty line of context %s does as git does', async (_, hunk, code) => {
  await asGit({ f: 'one\n\nold\nthree\n' }, `--- a/f\n+++ b/f\n${hunk}`, code);
});

it('the last of two modes of a new file is its mode', async () => {
  const twice = made.replace('new file mode', 'new file mode 100755\nnew file mode');
  await asGit({}, twice, 0);
});

it('names twice in a file left out change none in the directory', async () => {
  const names = '--- a/y\n+++ /dev/null\n';
  const patch = `diff --git a/y b/y\ndeleted file mode 100644\n${names}${names}@@ -1 +0,0 @@\n-a\n`;
  const { git, rifty } = await session(
    (r) => r.write('s/y', 'a\n').write('y', 'a\n').write('p', patch),
    [['apply', '../p']],
    's',
  );
  expect(git.said[0]).toMatchObject({ code: 0 });
  expect(rifty.said[0]).toMatchObject({ code: 128 });
  expect(rifty.files).toEqual(git.files);
});

// What stands after a line git does not read counts in bytes: `é` is two.
it.each([
  ['5 bytes', 'index', 0],
  ['6 bytes', 'index ', 128],
  ['4 bytes, none of ASCII', 'éé', 0],
  ['6 bytes, none of ASCII', 'ééé', 128],
])('a `diff --git` line of two names with %s after it does as git does', async (_, tail, code) => {
  await asGit({ x: 'a\n' }, `${x}diff --git a/q b/r\n${tail}`, code);
});

it.each([
  ['`old mode` alone that is none', x.replace('index', 'old mode 999999\nindex'), 128],
  ['`old mode` between hunks', twoHunks('old mode 100644\n'), 128],
  ['an `index` line between hunks', twoHunks('index 1111111..2222222\n'), 128],
])('a patch with %s does as git does', async (_, patch, code) => {
  await asGit({ ...files, x: 'a\n' }, patch, code);
});

it.each([
  [
    '`\\ No newline at end of file` without its LF',
    `${x}\\ No newline at end of file`,
    'no-newline',
  ],
  [
    'an LF blank line after `new file mode`: two patches of one file to git',
    `${x}${made.replace('--- ', '\n--- ')}`,
    'duplicate-path',
  ],
  ['a `diff --git` line alone before another file of `diff -u`', `${lone}\n${bare(x)}`, 'path'],
])('refuses a patch with %s and changes no file', async (_, patch, reason) => {
  const { git, rifty } = await apply({ f: 'one\n\nold\nthree\n', x: 'a\n' }, patch);
  expect(git.said[0]).toMatchObject({ code: 0 });
  expect(rifty.said[0]).toMatchObject({
    code: 128,
    err: expect.stringContaining(`git.apply.${reason}`),
  });
  expect(rifty.files).toContain('f one\n\nold\nthree\n');
  expect(rifty.files).toContain('x a\n');
});
