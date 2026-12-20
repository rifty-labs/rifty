import { describe, expect, it } from 'vitest';
import { memoryProject } from '../fixtures/memory-project.ts';
import { ProjectToolError, applyPatch } from './index.ts';
import { planUnifiedPatch } from './patch.ts';

// Issue #683 (ADR-0582 §3 correction 2026-12-20): hunk sizes are recounted from the body; the
// header's counts never decide where a body ends. Model-shaped patches through `applyPatch` on a
// real Memory VFS, as a host calls it: applied whole on the first call, or rejected with nothing
// written.
const start = {
  '/work/x.ts': 'import a\n\nfunction f() {\n  return 1;\n}\n\nfunction g() {\n  return 2;\n}\n',
  '/work/y.md': '# Title\n\nold line\n',
};

async function apply(patch: string, tree: Record<string, string> = start) {
  const { project, vfs } = await memoryProject(tree);
  const read = async () => {
    const files: Record<string, string> = {};
    for (const path of Object.keys(tree))
      files[path.slice('/work/'.length)] = await vfs.readFileText(path);
    return files;
  };
  const before = await read();
  try {
    const outcome = await applyPatch(project, patch);
    if (!outcome.ok) throw new Error(`host failure in a fault-free host: ${String(outcome.error)}`);
    return { files: await read() };
  } catch (error) {
    if (!(error instanceof ProjectToolError)) throw error;
    expect(await read()).toEqual(before);
    return { error: `${error.code}: ${error.message}` };
  }
}

const xHead = '--- a/x.ts\n+++ b/x.ts\n';
const yHead = '--- a/y.md\n+++ b/y.md\n';
const xEdited = 'import a\n\nfunction f() {\n  return 10;\n}\n\nfunction g() {\n  return 2;\n}\n';
const bothEdited =
  'import a\n\nfunction f() {\n  return 10;\n}\n\nfunction g() {\n  return 20;\n}\n';
const yEdited = '# Title\n\nnew line\n';

describe('applyPatch recounts hunk bodies (#683)', () => {
  it.each<[string, string, unknown]>([
    [
      'counts smaller than the body',
      `${xHead}@@ -3,1 +3,1 @@\n function f() {\n-  return 1;\n+  return 10;\n }\n`,
      { files: { 'x.ts': xEdited, 'y.md': start['/work/y.md'] } },
    ],
    [
      'counts larger than the body',
      `${xHead}@@ -3,7 +3,9 @@\n function f() {\n-  return 1;\n+  return 10;\n }\n`,
      { files: { 'x.ts': xEdited, 'y.md': start['/work/y.md'] } },
    ],
    [
      'a blank line read as empty context, counts wrong',
      `${xHead}@@ -4,2 +4,2 @@\n-  return 1;\n+  return 10;\n }\n\n function g() {\n`,
      { files: { 'x.ts': xEdited, 'y.md': start['/work/y.md'] } },
    ],
    [
      'two hunks, both miscounted',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n }\n@@ -8,5 +8,5 @@\n-  return 2;\n+  return 20;\n`,
      { files: { 'x.ts': bothEdited, 'y.md': start['/work/y.md'] } },
    ],
    [
      'two files, miscounted, no diff --git',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n }\n${yHead}@@ -1,1 +1,1 @@\n \n-old line\n+new line\n`,
      { files: { 'x.ts': xEdited, 'y.md': yEdited } },
    ],
    [
      'two files with git headers, miscounted',
      `diff --git a/x.ts b/x.ts\nindex 1..2 100644\n${xHead}@@ -4,9 +4,9 @@\n-  return 1;\n+  return 10;\ndiff --git a/y.md b/y.md\n${yHead}@@ -3 +3,4 @@\n-old line\n+new line\n`,
      { files: { 'x.ts': xEdited, 'y.md': yEdited } },
    ],
    [
      'a fenced patch with prose around it and blank lines before the fence',
      `Here is the fix:\n\n\`\`\`diff\n${xHead}@@ -4,1 +4,1 @@\n-  return 1;\n+  return 10;\n }\n\n\n\`\`\`\n\nThis returns 10.\n- done\n`,
      { files: { 'x.ts': xEdited, 'y.md': start['/work/y.md'] } },
    ],
    [
      'trailing blank and tab-only lines after the last hunk',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n }\n\n\t\n\n`,
      { files: { 'x.ts': xEdited, 'y.md': start['/work/y.md'] } },
    ],
    [
      'prose right after an unfenced body, no edit after it',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\nThat is all.\n`,
      { files: { 'x.ts': xEdited, 'y.md': start['/work/y.md'] } },
    ],
    [
      'a trailing blank line that is also the empty line after the hunk',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n }\n\n`,
      { files: { 'x.ts': xEdited, 'y.md': start['/work/y.md'] } },
    ],
  ])('%s: applied whole', async (_name, patch, expected) => {
    expect(await apply(patch)).toEqual(expected);
  });

  const unexpected = (line: string, hunk: string) =>
    `patch-malformed: malformed patch — unexpected line "${line}" inside hunk ${hunk}`;
  it.each<[string, string, string]>([
    [
      'prose right after an unfenced body, an edit after it: could be a mangled body line',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\nThat is all.\n- done\n`,
      unexpected('That is all.', '@@ -4 +4 @@'),
    ],
    [
      'a body line that lost its prefix, edits after it',
      `${xHead}@@ -3,4 +3,4 @@\n function f() {\n-  return 1;\n+  return 10;\n}\n-\n+// end\n`,
      unexpected('}', '@@ -3,4 +3,4 @@'),
    ],
    [
      'a blank line between two hunks of one file, the counts not taking it',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n\n@@ -8 +8 @@\n-  return 2;\n+  return 20;\n`,
      'patch-malformed: malformed patch — hunk "@@ -8 +8 @@" has no file header (--- / +++) right before it; the hunks of one file follow one another directly',
    ],
    [
      'prose between two hunks of one file',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\nThen:\n@@ -8 +8 @@\n-  return 2;\n+  return 20;\n`,
      'patch-malformed: malformed patch — hunk "@@ -8 +8 @@" has no file header (--- / +++) right before it; the hunks of one file follow one another directly',
    ],
    [
      'half a file header (its --- dropped): never the next file into this one',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n+++ b/y.md\n@@ -0,0 +1 @@\n+top\n`,
      unexpected('+++ b/y.md', '@@ -4 +4 @@'),
    ],
    [
      'a pure insertion whose header counts old lines: its place is unknown',
      `${xHead}@@ -4,1 +4,2 @@\n+  // note\n`,
      'patch-malformed: malformed patch — hunk @@ -4,1 +4,2 @@ has no context or deleted lines, but its header counts 1: without them its place is unknown',
    ],
    [
      'an edit the recounted body does not match',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n- done\n`,
      'patch-hunk-mismatch: hunk @@ -4 +4 @@ does not match the current content of x.ts',
    ],
  ])('%s: rejected, nothing written', async (_name, patch, error) => {
    expect(await apply(patch)).toEqual({ error });
  });
});

// Review of the rule (independent critic, 2026-12-20): patches that lost an edit, misplaced one, or
// rejected real git output under the first draft.
describe("applyPatch recount: the critic's cases (#683)", () => {
  const readme = { '/work/R.md': 'Install:\n```sh\nnpm i\n```\n' };
  const rHead = '--- a/R.md\n+++ b/R.md\n';
  it.each<[string, Record<string, string>, string, unknown]>([
    [
      '1 a code fence that lost its space inside a fenced patch: never ends the body',
      readme,
      `\`\`\`diff\n${rHead}@@ -1,3 +1,3 @@\n Install:\n\`\`\`sh\n-npm i\n+pnpm i\n\`\`\`\n`,
      {
        error:
          'patch-malformed: malformed patch — unexpected line "```sh" inside hunk @@ -1,3 +1,3 @@',
      },
    ],
    [
      '1 a bare fence that lost its space, edits after it, then the closing fence',
      readme,
      `\`\`\`diff\n${rHead}@@ -2,3 +2,3 @@\n \`\`\`sh\n-npm i\n+pnpm i\n\`\`\`\n-x\n+y\n\`\`\`\n`,
      {
        error:
          'patch-malformed: malformed patch — unexpected line "```" inside hunk @@ -2,3 +2,3 @@',
      },
    ],
    [
      '1 a bare fence after an unfenced body, an edit after it: no fence to close',
      readme,
      `${rHead}@@ -3,1 +3,1 @@\n-npm i\n+pnpm i\n\`\`\`\n-x\n`,
      {
        error:
          'patch-malformed: malformed patch — unexpected line "```" inside hunk @@ -3,1 +3,1 @@',
      },
    ],
    [
      '1 a bare fence after an unfenced body, nothing after it: prose',
      readme,
      `${rHead}@@ -3,1 +3,1 @@\n-npm i\n+pnpm i\n\`\`\`\n`,
      { files: { 'R.md': 'Install:\n```sh\npnpm i\n```\n' } },
    ],
    [
      '2 a trailing empty line that, read as context, places the hunk elsewhere',
      { '/work/g.py': 'if x:\n    y = 1\nz()\nif x:\n    y = 1\n\nw()\n' },
      '--- a/g.py\n+++ b/g.py\n@@ -1,3 +1,3 @@\n if x:\n-    y = 1\n+    y = 2\n\n',
      {
        error:
          'patch-hunk-ambiguous: hunk @@ -1,3 +1,3 @@ lands elsewhere in g.py if the blank line after it is context — ambiguous',
      },
    ],
    [
      '3 git diff: an empty context line (a space) ends a hunk, the next hunk follows',
      { '/work/h.py': 'def f():\n    return 1\n\ndef g():\n    return 2\n' },
      '--- a/h.py\n+++ b/h.py\n@@ -1,3 +1,3 @@\n def f():\n-    return 1\n+    return 10\n \n@@ -4,2 +4,2 @@\n def g():\n-    return 2\n+    return 20\n',
      { files: { 'h.py': 'def f():\n    return 10\n\ndef g():\n    return 20\n' } },
    ],
    [
      '3 a space-only line after the last hunk is context, as in git: it must match',
      { '/work/h.py': 'def f():\n    return 1\n' },
      '--- a/h.py\n+++ b/h.py\n@@ -1,2 +1,2 @@\n def f():\n-    return 1\n+    return 10\n  \n',
      {
        error:
          'patch-hunk-mismatch: hunk @@ -1,2 +1,2 @@ does not match the current content of h.py',
      },
    ],
    [
      '5 a header that counts no old line, a body that has one: its number reads two ways',
      { '/work/c.js': 'a\n}\n}\n' },
      '--- a/c.js\n+++ b/c.js\n@@ -2,0 +3 @@\n+  b\n }\n',
      {
        error:
          'patch-malformed: malformed patch — hunk @@ -2,0 +3 @@ has context or deleted lines, but its header counts none: its line number reads two ways',
      },
    ],
    [
      '7 a two-part number after `-- ` is no git version: the deletion is not dropped',
      { '/work/n.md': 'x\n- \n' },
      '--- a/n.md\n+++ b/n.md\n@@ -1,2 +1,1 @@\n x\n-- \n1.5\n',
      { files: { 'n.md': 'x\n' } },
    ],
  ])('%s', async (_name, tree, patch, expected) => {
    expect(await apply(patch, tree)).toEqual(expected);
  });
});

// Review round 1 (2026-12-20): a line that ends a run but could itself be a body line (a file
// header pair, a fence or a `diff` line that lost its space, a signature-like pair), prose `+` after
// a blank line, fences other than three backticks, CRLF separators, a blank line between hunks.
describe('applyPatch recount: review round 1 (#683)', () => {
  const tick = '```';
  it.each<[string, Record<string, string>, string, unknown]>([
    [
      'a deleted `-- x` then an added `++ y` before the next hunk: never read as another file',
      { '/work/main.sql': 'head\n-- helper\nold\n', '/work/helper': 'old\n' },
      '--- a/main.sql\n+++ b/main.sql\n@@ -1,3 +1,3 @@\n-head\n+HEAD\n--- helper\n+++ dest\n@@ -3 +3 @@\n-old\n+NEW\n',
      {
        error:
          'patch-hunk-ambiguous: hunk @@ -1,3 +1,3 @@ is followed by "--- helper" / "+++ dest", which may be a deleted and an added line of main.sql — ambiguous',
      },
    ],
    [
      'a `+` line after a blank line the header counts end the hunk before',
      { '/work/x': 'old\n\nfoo\n' },
      '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n\n+ done\n',
      {
        error:
          'patch-malformed: malformed patch — hunk @@ -1 +1 @@ counts its lines up to the blank line before "+ done": the lines after it may be no part of it',
      },
    ],
    [
      'two bare code fences of the edited file, both stripped of their space, edits between',
      { '/work/x': `old\n${tick}\nlost\n${tick}\n` },
      `${tick}diff\n--- a/x\n+++ b/x\n@@ -1,4 +1,4 @@\n-old\n+new\n${tick}\n-lost\n+LOST\n${tick}\n${tick}\n`,
      {
        error: `patch-malformed: malformed patch — unexpected line "${tick}" inside hunk @@ -1,4 +1,4 @@`,
      },
    ],
    [
      'a `diff -u` context line that lost its space, edits after it',
      { '/work/run.sh': 'set -e\ndiff -u a b\necho old\n' },
      '--- a/run.sh\n+++ b/run.sh\n@@ -1,3 +1,3 @@\n set -e\ndiff -u a b\n-echo old\n+echo new\n',
      {
        error:
          'patch-malformed: malformed patch — unexpected line "diff -u a b" inside hunk @@ -1,3 +1,3 @@',
      },
    ],
    [
      'a deleted `- ` then a version-like context line that lost its space, edits after it',
      { '/work/n.md': 'x\n- \n1.2.3\ny\n' },
      '--- a/n.md\n+++ b/n.md\n@@ -1,4 +1,4 @@\n x\n-- \n1.2.3\n-y\n+Y\n',
      {
        error:
          'patch-malformed: malformed patch — unexpected line "1.2.3" inside hunk @@ -1,4 +1,4 @@',
      },
    ],
    [
      'a patch fenced with four backticks',
      { '/work/x': 'a\nb\n' },
      '````diff\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n````\n',
      { files: { x: 'a\nc\n' } },
    ],
    [
      'a patch fenced with tildes',
      { '/work/x': 'a\nb\n' },
      '~~~diff\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n~~~\n',
      { files: { x: 'a\nc\n' } },
    ],
    [
      'CRLF: a trailing empty line that, read as context, places the hunk elsewhere',
      { '/work/g.py': 'if x:\r\n    y = 1\r\nz()\r\nif x:\r\n    y = 1\r\n\r\nw()\r\n' },
      '--- a/g.py\r\n+++ b/g.py\r\n@@ -1,3 +1,3 @@\r\n if x:\r\n-    y = 1\r\n+    y = 2\r\n\r\n',
      {
        error:
          'patch-hunk-ambiguous: hunk @@ -1,3 +1,3 @@\r lands elsewhere in g.py if the blank line after it is context — ambiguous',
      },
    ],
    [
      'a blank line between two hunks of one file, the counts taking it (empty context)',
      { '/work/f.js': 'function a() {\n  x\n}\n\nfunction b() {\n  p\n  q\n  r\n}\n' },
      '--- a/f.js\n+++ b/f.js\n@@ -1,4 +1,4 @@\n function a() {\n-  x\n+  X\n }\n\n@@ -6,3 +6,3 @@\n   p\n-  q\n+  Q\n   r\n',
      {
        files: { 'f.js': 'function a() {\n  X\n}\n\nfunction b() {\n  p\n  Q\n  r\n}\n' },
      },
    ],
    [
      'r2: the blank line after the second hunk places it elsewhere',
      { '/work/x': 'a\nx\nb\nc\nb\n\n' },
      '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+A\n@@ -3 +3 @@\n-b\n+B\n\n',
      {
        error:
          'patch-hunk-ambiguous: hunk @@ -3 +3 @@ lands elsewhere in x if the blank line after it is context — ambiguous',
      },
    ],
    [
      'r2: a dropped file header, a blank line in its place, the next hunk matching here',
      { '/work/f': 'x\n}\n', '/work/g': 'y\n}\n' },
      '--- a/f\n+++ b/f\n@@ -1,1 +1,1 @@\n-x\n+X\n\n@@ -2,1 +2,1 @@\n-}\n+};\n',
      {
        error:
          'patch-malformed: malformed patch — hunk "@@ -2,1 +2,1 @@" has no file header (--- / +++) right before it; the hunks of one file follow one another directly',
      },
    ],
    [
      'r2: a line starting with a backslash is no marker unless `\\ ` (git)',
      { '/work/d.tex': 'a\nb\n\\section{x}\nmore\n' },
      '--- a/d.tex\n+++ b/d.tex\n@@ -1,3 +1,3 @@\n a\n-b\n+c\n\\section{x}\n',
      { files: { 'd.tex': 'a\nc\n\\section{x}\nmore\n' } },
    ],
    [
      'r2: an unsigned format-patch series whose message has bullets (git 2.50.1)',
      { '/work/x': 'a\nb\n', '/work/y': 'p\n' },
      'From 000f90d586a227b338c6d33efea8b2e4086a3f4d Mon Sep 17 00:00:00 2001\nFrom: t <t@t>\nDate: Sun, 20 Dec 2026 19:13:01 +0100\nSubject: [PATCH 1/2] first\n\n---\n x | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n\ndiff --git a/x b/x\nindex 422c2b7..f21fa3b 100644\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-a\n+A\n b\n\nFrom 6882e03060361d6e2c388d9be0f00897627e2c46 Mon Sep 17 00:00:00 2001\nFrom: t <t@t>\nDate: Sun, 20 Dec 2026 19:13:02 +0100\nSubject: [PATCH 2/2] second\n\n- bullet one\n- bullet two\n---\n y | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n\ndiff --git a/y b/y\nindex 1a9cc2b..52c184f 100644\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-p\n+P\n',
      { files: { x: 'A\nb\n', y: 'P\n' } },
    ],
    [
      'r2: two fenced patches, bullets between: prose (no fence that closes a patch fence after them)',
      { '/work/x': 'a\n', '/work/y': 'b\n' },
      `${tick}diff\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+A\n${tick}\n\n- changed x\n\n${tick}diff\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-b\n+B\n${tick}\n`,
      { files: { x: 'A\n', y: 'B\n' } },
    ],
    [
      'r3: mixed LF and CRLF empty lines after a hunk, both read as context',
      { '/work/x': 'a\n\nx\na\n\n\r\nz\n' },
      '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+A\n\n\r\n',
      {
        error:
          'patch-hunk-ambiguous: hunk @@ -1 +1 @@ lands elsewhere in x if the blank line after it is context — ambiguous',
      },
    ],
    [
      'r3: the `-- x` a header could delete stands before the hunk: no other reading',
      { '/work/x': '-- a/y\nhead\n', '/work/y': 'old\n' },
      '--- a/x\n+++ b/x\n@@ -2 +2 @@\n-head\n+HEAD\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-old\n+NEW\n',
      { files: { x: '-- a/y\nHEAD\n', y: 'NEW\n' } },
    ],
    [
      'r3: unfenced, two code fences of the file stripped of their space, an edit after them',
      { '/work/R.md': `text\n${tick}\ncode\n${tick}\nold\nend\n` },
      `--- a/R.md\n+++ b/R.md\n@@ -1,6 +1,6 @@\n text\n${tick}\n code\n${tick}\n-old\n+new\n end\n`,
      {
        error: `patch-malformed: malformed patch — unexpected line "${tick}" inside hunk @@ -1,6 +1,6 @@`,
      },
    ],
    [
      'r3: a stripped fence of the file "closes" a fenced patch, edits then the next file',
      { '/work/R.md': `text\n${tick}\nold\nend\n`, '/work/g': 'x\ny\n' },
      `${tick}diff\n--- a/R.md\n+++ b/R.md\n@@ -1,4 +1,4 @@\n text\n${tick}\n-old\n+new\n end\n--- a/g\n+++ b/g\n@@ -1,2 +1,2 @@\n x\n-y\n+Y\n${tick}\n`,
      {
        error: `patch-malformed: malformed patch — unexpected line "${tick}" inside hunk @@ -1,4 +1,4 @@`,
      },
    ],
    [
      'r3: a hunk with no body whose header counts additions, then the next hunk',
      { '/work/f': 'a\nb\nc\nd\ne\n' },
      '--- a/f\n+++ b/f\n@@ -1,0 +2,2 @@\n@@ -4,1 +6,1 @@\n-d\n+D\n',
      {
        error:
          'patch-malformed: malformed patch — hunk @@ -1,0 +2,2 @@ has no body, but its header counts lines: they would be lost',
      },
    ],
    [
      'r3: a creation whose hunk was cut off',
      { '/work/f': 'a\n' },
      '--- /dev/null\n+++ b/new\n@@ -0,0 +1,3 @@\n',
      {
        error:
          'patch-malformed: malformed patch — hunk @@ -0,0 +1,3 @@ has no body, but its header counts lines: they would be lost',
      },
    ],
    [
      'r3: counts up to an empty line, a context line after it: the hunk goes on',
      { '/work/f.py': 'def f():\n    return 1\n\ndef g():\n    pass\n' },
      '--- a/f.py\n+++ b/f.py\n@@ -1,2 +1,2 @@\n def f():\n-    return 1\n+    return 2\n\n def g():\n-    pass\n+    return 3\n',
      { files: { 'f.py': 'def f():\n    return 2\n\ndef g():\n    return 3\n' } },
    ],
  ])('%s', async (_name, tree, patch, expected) => {
    expect(await apply(patch, tree)).toEqual(expected);
  });

  // Each empty separator may be context: a hunk placed by its text is re-placed per count only
  // where the count could move it (Codex/Claude review round 1: quadratic in the blank lines).
  // Claude round 3: a context-only hunk, N blank lines, another place with more after it.
  it('a context-only hunk with 50 000 trailing blank lines, more elsewhere: well under a second', () => {
    const n = 50_000;
    const patch = `--- a/x\n+++ b/x\n@@ -1 +1 @@\n a\n${'\n'.repeat(n)}`;
    const file = `a\nb\na\n${'\n'.repeat(n + 1)}z\n`;
    const started = performance.now();
    expect(planUnifiedPatch(patch, () => file)).toEqual([
      { path: 'x', action: 'write', content: file },
    ]);
    // physical: observed 20 ms, margin 50× (M-series local 2026-12-20; before the fix minutes)
    expect(performance.now() - started).toBeLessThan(1000);
  });

  // Codex round 3: one trailing blank line after a long body on repeated text.
  it('a 50 000-line body on repeated text, one trailing blank line: well under a second', () => {
    const n = 50_000;
    const patch = `--- a/x\n+++ b/x\n@@ -1,${n} +1,${n} @@\n-a\n+A\n${' a\n'.repeat(n - 1)}\n`;
    const file = `${'a\n'.repeat(2 * n)}z\n`;
    const started = performance.now();
    expect(planUnifiedPatch(patch, () => file)).toEqual([
      { path: 'x', action: 'write', content: `A${file.slice(1)}` },
    ]);
    // physical: observed 50 ms, margin 20× (M-series local 2026-12-20; before the fix ≈ 11 s)
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each([
    ['a file without empty lines', 'a\nb\n'],
    ['a file of empty lines', `a\n${'\n'.repeat(50_000)}`],
    ['empty lines away from the hunk', `a\nb\n${'\n'.repeat(50_000)}c\n`],
    // Codex round 2: two other places, each followed by as many empty lines.
    [
      'its text twice more, each followed by them',
      `a\nb\n${`a\n${'\n'.repeat(50_000)}z\n`.repeat(2)}`,
    ],
  ])('50 000 trailing blank lines on %s: well under a second', (_name, file) => {
    const patch = `--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+A\n${'\n'.repeat(50_000)}`;
    const started = performance.now();
    expect(planUnifiedPatch(patch, () => file)).toEqual([
      { path: 'x', action: 'write', content: `A${file.slice(1)}` },
    ]);
    // physical: observed 10 ms, margin 100× (M-series local 2026-12-20, worst row; before the
    // fix 10–50 s a row, main's engine ≤ 3 ms)
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
