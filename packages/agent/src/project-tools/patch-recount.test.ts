import { describe, expect, it } from 'vitest';
import * as main from '../fixtures/main-apply-patch-a629885eb.ts';
import { memoryProject } from '../fixtures/memory-project.ts';
import { ProjectToolError, applyPatch } from './index.ts';
import { planUnifiedPatch } from './patch.ts';

// #683 (ADR-0582 §3, two passes): main's reading first, untouched; a patch it rejects as malformed
// is read again with its counts ignored, in a closed grammar (an optional fence around the whole
// patch, file headers, `@@` headers with numbers, bodies, trailing blank lines); any other line
// rejects the whole patch with main's error. `main` = the frozen engine of origin/main. A second
// reading that is read but refused (no fit, ambiguous) also leaves main's error, the refusal its
// `cause` (`refused`).
type Result = { files: Record<string, string> } | { error: string; refused?: string };

async function apply(tree: Record<string, string>, patch: string): Promise<Result> {
  const { project, vfs } = await memoryProject(
    Object.fromEntries(Object.entries(tree).map(([name, text]) => [`/work/${name}`, text])),
  );
  const read = async () => {
    const files: Record<string, string> = {};
    for (const name of Object.keys(tree))
      if (await vfs.exists(`/work/${name}`)) files[name] = await vfs.readFileText(`/work/${name}`);
    for (const entry of await vfs.readdir('/work'))
      if (!(entry.name in files) && !entry.isDirectory)
        files[entry.name] = await vfs.readFileText(`/work/${entry.name}`);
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
    const { cause } = error;
    if (!(cause instanceof ProjectToolError)) return { error: `${error.code}: ${error.message}` };
    return { error: `${error.code}: ${error.message}`, refused: `${cause.code}: ${cause.message}` };
  }
}

/** The frozen main engine's result, in the same shape (no VFS: a pure plan). */
function mainResult(tree: Record<string, string>, patch: string): Result | 'malformed' {
  try {
    const files = { ...tree };
    for (const change of main.planUnifiedPatch(patch, (path) => tree[path] ?? null)) {
      if (change.action === 'delete') delete files[change.path];
      else files[change.path] = change.content ?? '';
    }
    return { files };
  } catch (error) {
    if (error instanceof ProjectToolError && error.code === 'patch-malformed') return 'malformed';
    if (error instanceof ProjectToolError) return { error: `${error.code}: ${error.message}` };
    return { error: `${(error as Error).name}: ${(error as Error).message}` };
  }
}
function mainError(tree: Record<string, string>, patch: string): string {
  try {
    main.planUnifiedPatch(patch, (path) => tree[path] ?? null);
  } catch (error) {
    if (error instanceof ProjectToolError) return `${error.code}: ${error.message}`;
  }
  throw new Error('main applied it');
}

const x = {
  'x.ts': 'import a\n\nfunction f() {\n  return 1;\n}\n\nfunction g() {\n  return 2;\n}\n',
  'y.md': '# Title\n\nold line\n',
};
const xHead = '--- a/x.ts\n+++ b/x.ts\n';
const yHead = '--- a/y.md\n+++ b/y.md\n';
const x10 = 'import a\n\nfunction f() {\n  return 10;\n}\n\nfunction g() {\n  return 2;\n}\n';
const x1020 = 'import a\n\nfunction f() {\n  return 10;\n}\n\nfunction g() {\n  return 20;\n}\n';
const yNew = '# Title\n\nnew line\n';
const tick = '```';

describe('applyPatch: wrong counts, right text — applied on the first call (#683)', () => {
  it.each<[string, string, Record<string, string>]>([
    [
      'counts smaller than the body',
      `${xHead}@@ -3,1 +3,1 @@\n function f() {\n-  return 1;\n+  return 10;\n }\n`,
      { ...x, 'x.ts': x10 },
    ],
    [
      'counts larger than the body',
      `${xHead}@@ -3,7 +3,9 @@\n function f() {\n-  return 1;\n+  return 10;\n }\n`,
      { ...x, 'x.ts': x10 },
    ],
    [
      'no counts, one line taken for each side',
      `${xHead}@@ -3 +3 @@\n function f() {\n-  return 1;\n+  return 10;\n }\n`,
      { ...x, 'x.ts': x10 },
    ],
    [
      'an empty line as empty context, counts wrong',
      `${xHead}@@ -4,2 +4,3 @@\n-  return 1;\n+  return 10;\n }\n\n function g() {\n`,
      { ...x, 'x.ts': x10 },
    ],
    [
      'two hunks, both miscounted',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n }\n@@ -8,5 +8,5 @@\n-  return 2;\n+  return 20;\n`,
      { ...x, 'x.ts': x1020 },
    ],
    [
      'two files, no diff --git',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n }\n${yHead}@@ -1,1 +1,1 @@\n \n-old line\n+new line\n`,
      { 'x.ts': x10, 'y.md': yNew },
    ],
    [
      'two files with git headers',
      `diff --git a/x.ts b/x.ts\nindex 1..2 100644\n${xHead}@@ -4,9 +4,9 @@\n-  return 1;\n+  return 10;\ndiff --git a/y.md b/y.md\n${yHead}@@ -3 +3,4 @@\n-old line\n+new line\n`,
      { 'x.ts': x10, 'y.md': yNew },
    ],
    [
      'fenced, blank lines around the fence, one before the closing fence',
      `\n${tick}diff\n${xHead}@@ -4,1 +4,2 @@\n-  return 1;\n+  return 10;\n }\n\n${tick}\n\n`,
      { ...x, 'x.ts': x10 },
    ],
    [
      'fenced with tildes, no final newline',
      `~~~patch\n${xHead}@@ -4,3 +4 @@\n-  return 1;\n+  return 10;\n~~~`,
      { ...x, 'x.ts': x10 },
    ],
    [
      'a trailing tab-only line after the last hunk',
      `${xHead}@@ -4,7 +4 @@\n-  return 1;\n+  return 10;\n }\n\t\n`,
      { ...x, 'x.ts': x10 },
    ],
    [
      'a creation whose header counts too few lines',
      '--- /dev/null\n+++ b/n.ts\n@@ -0,0 +1 @@\n+one\n+two\n',
      { ...x, 'n.ts': 'one\ntwo\n' },
    ],
    [
      'a deletion whose header counts too many lines',
      '--- a/y.md\n+++ /dev/null\n@@ -1,9 +0,0 @@\n-# Title\n-\n-old line\n',
      { 'x.ts': x['x.ts'] },
    ],
  ])('%s', async (_name, patch, files) => {
    expect(mainResult(x, patch)).toBe('malformed');
    expect(await apply(x, patch)).toEqual({ files });
  });

  it.each<[string, string, string]>([
    [
      'prose before the patch: no prose in the second pass',
      `Here is the fix:\n${xHead}@@ -4 +4,9 @@\n-  return 1;\n+  return 10;\n }\n`,
      'patch-malformed',
    ],
    [
      'text after the closing fence',
      `${tick}diff\n${xHead}@@ -4 +4,9 @@\n-  return 1;\n+  return 10;\n${tick}\nThis returns 10.\n`,
      'patch-malformed',
    ],
    [
      'an opening fence with no closing one',
      `${tick}diff\n${xHead}@@ -4 +4,9 @@\n-  return 1;\n+  return 10;\n`,
      'patch-malformed',
    ],
    [
      '`@@` with no numbers still rejects (a later PR)',
      `${xHead}@@\n-  return 1;\n+  return 10;\n`,
      'patch-malformed',
    ],
  ])('%s: main’s rejection, nothing written', async (_name, patch, code) => {
    const expected = mainError(x, patch);
    expect(expected.startsWith(code)).toBe(true);
    expect(await apply(x, patch)).toEqual({ error: expected });
  });

  it('several trailing blank lines, the file has empty lines: any may be context — ambiguous', async () => {
    const patch = `${xHead}@@ -4,7 +4 @@\n-  return 1;\n+  return 10;\n }\n\n\t\n\n`;
    expect(mainResult(x, patch)).toBe('malformed');
    expect(await apply(x, patch)).toEqual({
      error: mainError(x, patch),
      refused:
        'patch-hunk-ambiguous: line "" after hunk @@ -4,7 +4 @@ reads two ways in x.ts (a line of the file, or the patch\'s own) — ambiguous',
    });
  });

  it("a recounted hunk that does not match: main's error, the hunk named as written in its cause", async () => {
    const patch = `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n- done\n`;
    expect(mainResult(x, patch)).toBe('malformed');
    expect(await apply(x, patch)).toEqual({
      error: mainError(x, patch),
      refused: 'patch-hunk-mismatch: hunk @@ -4 +4 @@ does not match the current content of x.ts',
    });
  });
});

// Every defect the four review rounds of the first design confirmed, and its critic's cases, as
// data: each comes out as a reject or as the right file. `main-applies`/`main-rejects`: pass 1
// decides, main's result kept (asserted against the frozen engine).
type Expected = Result | 'main-applies' | 'main-rejects' | { readonly refused: string };
const R = { 'R.md': `Install:\n${tick}sh\nnpm i\n${tick}\n` };
const rHead = '--- a/R.md\n+++ b/R.md\n';
const x3 = { x: 'a\nb\n\nc\nd\ne\n' };
const h3 = '--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n';
const mismatch = (hunk: string, path: string) => ({
  refused: `patch-hunk-mismatch: hunk ${hunk} does not match the current content of ${path}`,
});
const G_PY =
  'def f(items):\n    for i in items:\n        log(i)\n    done()\n\ndef g(items):\n    for i in items:\n        log(i)\n\nprint(g([]))\n';
const twoWays = (line: string, hunk: string, path: string) => ({
  refused: `patch-hunk-ambiguous: line "${line}" after hunk ${hunk} reads two ways in ${path} (a line of the file, or the patch's own) — ambiguous`,
});
const CASES: [string, Record<string, string>, string, Expected][] = [
  // The first design's own rows.
  [
    'prose right after an unfenced body, an edit after it',
    x,
    `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\nThat is all.\n- done\n`,
    'main-applies',
  ],
  [
    'a body line that lost its prefix, edits after it',
    x,
    `${xHead}@@ -3,4 +3,4 @@\n function f() {\n-  return 1;\n+  return 10;\n}\n-\n+// end\n`,
    'main-rejects',
  ],
  [
    'a blank line between two hunks, the counts not taking it: a dropped file header may stand there',
    x,
    `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n\n@@ -8 +8 @@\n-  return 2;\n+  return 20;\n`,
    'main-rejects',
  ],
  [
    'prose between two hunks',
    x,
    `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\nThen:\n@@ -8 +8 @@\n-  return 2;\n+  return 20;\n`,
    'main-rejects',
  ],
  [
    'half a file header (its --- dropped): never the next file into this one',
    x,
    `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n+++ b/y.md\n@@ -0,0 +1 @@\n+top\n`,
    'main-rejects',
  ],
  [
    'a pure insertion whose header counts old lines',
    x,
    `${xHead}@@ -4,1 +4,2 @@\n+  // note\n`,
    'main-rejects',
  ],
  [
    'the same, miscounted: its number reads two ways (after line 4, or from it)',
    x,
    `${xHead}@@ -4,1 +4,7 @@\n+  // note\n+  // more\n`,
    'main-rejects',
  ],
  [
    'a pure insertion, a trailing blank line: no body (as context it would follow the insertion point)',
    { x: 'a\nb\n' },
    '--- a/x\n+++ b/x\n@@ -1,0 +2,9 @@\n+new\n\n',
    { files: { x: 'a\nnew\nb\n' } },
  ],
  [
    'a dropped file header, a blank line in its place, the blank line matching past the end',
    { y: 'p\n' },
    '--- a/y\n+++ b/y\n@@ -1 +1,4 @@\n-p\n+P\n\n@@ -0,0 +1 @@\n+y\n',
    'main-rejects',
  ],
  // Critic of the first design.
  [
    '1 a code fence that lost its space inside a fenced patch',
    R,
    `${tick}diff\n${rHead}@@ -1,3 +1,3 @@\n Install:\n${tick}sh\n-npm i\n+pnpm i\n${tick}\n`,
    'main-rejects',
  ],
  [
    '1 a bare fence that lost its space, edits after it, then the closing fence',
    R,
    `${tick}diff\n${rHead}@@ -2,3 +2,3 @@\n ${tick}sh\n-npm i\n+pnpm i\n${tick}\n-x\n+y\n${tick}\n`,
    'main-rejects',
  ],
  [
    '1 a bare fence after an unfenced body, an edit after it',
    R,
    `${rHead}@@ -3,1 +3,1 @@\n-npm i\n+pnpm i\n${tick}\n-x\n`,
    'main-applies',
  ],
  [
    '2 a trailing empty line the counts take as context',
    { 'g.py': 'if x:\n    y = 1\nz()\nif x:\n    y = 1\n\nw()\n' },
    '--- a/g.py\n+++ b/g.py\n@@ -1,3 +1,3 @@\n if x:\n-    y = 1\n+    y = 2\n\n',
    'main-applies',
  ],
  [
    '2 the same, miscounted: placed without it, or with it elsewhere — ambiguous',
    { 'g.py': 'if x:\n    y = 1\nz()\nif x:\n    y = 1\n\nw()\n' },
    '--- a/g.py\n+++ b/g.py\n@@ -1,5 +1,5 @@\n if x:\n-    y = 1\n+    y = 2\n\n',
    {
      refused:
        'patch-hunk-ambiguous: line "" after hunk @@ -1,5 +1,5 @@ reads two ways in g.py (a line of the file, or the patch\'s own) — ambiguous',
    },
  ],
  [
    '2 CRLF, miscounted: the same',
    { 'g.py': 'if x:\r\n    y = 1\r\nz()\r\nif x:\r\n    y = 1\r\n\r\nw()\r\n' },
    '--- a/g.py\r\n+++ b/g.py\r\n@@ -1,3 +1,3 @@\r\n if x:\r\n-    y = 1\r\n+    y = 2\r\n\r\n',
    {
      refused:
        'patch-hunk-ambiguous: line "\r" after hunk @@ -1,3 +1,3 @@\r reads two ways in g.py (a line of the file, or the patch\'s own) — ambiguous',
    },
  ],
  [
    '5 a header counting no old line over a body with one: its number reads two ways',
    { 'c.js': 'a\n}\n}\n' },
    '--- a/c.js\n+++ b/c.js\n@@ -2,0 +3,5 @@\n+  b\n }\n',
    'main-rejects',
  ],
  [
    '7 `-- ` then a two-part number',
    { 'n.md': 'x\n- \n' },
    '--- a/n.md\n+++ b/n.md\n@@ -1,2 +1,1 @@\n x\n-- \n1.5\n',
    'main-applies',
  ],
  // Review round 1.
  [
    'r1 a deleted `-- x` then an added `++ y` before the next hunk: both fit — ambiguous',
    { 'main.sql': 'head\n-- helper\nold\n', helper: 'old\n' },
    '--- a/main.sql\n+++ b/main.sql\n@@ -1,3 +1,3 @@\n-head\n+HEAD\n--- helper\n+++ dest\n@@ -3 +3 @@\n-old\n+NEW\n',
    {
      refused:
        'patch-hunk-ambiguous: line "--- helper" after hunk @@ -1,3 +1,3 @@ reads two ways in main.sql (a line of the file, or the patch\'s own) — ambiguous',
    },
  ],
  [
    'r1 a `+` line after a blank line that matches the file: written (the accepted class)',
    { x: 'old\n\nfoo\n' },
    '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n\n+ done\n',
    { files: { x: 'new\n\n done\nfoo\n' } },
  ],
  [
    'r1 two code fences of the file, both stripped, edits between',
    { x: `old\n${tick}\nlost\n${tick}\n` },
    `${tick}diff\n--- a/x\n+++ b/x\n@@ -1,4 +1,4 @@\n-old\n+new\n${tick}\n-lost\n+LOST\n${tick}\n${tick}\n`,
    'main-rejects',
  ],
  [
    'r1 a `diff -u` context line that lost its space, edits after it',
    { 'run.sh': 'set -e\ndiff -u a b\necho old\n' },
    '--- a/run.sh\n+++ b/run.sh\n@@ -1,3 +1,3 @@\n set -e\ndiff -u a b\n-echo old\n+echo new\n',
    'main-rejects',
  ],
  [
    'r1 a deleted `- ` then a version-like line that lost its space, edits after it',
    { 'n.md': 'x\n- \n1.2.3\ny\n' },
    '--- a/n.md\n+++ b/n.md\n@@ -1,4 +1,4 @@\n x\n-- \n1.2.3\n-y\n+Y\n',
    'main-rejects',
  ],
  [
    'r1 four backticks',
    { x: 'a\nb\n' },
    '````diff\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n````\n',
    'main-applies',
  ],
  [
    'r1 four backticks, miscounted',
    { x: 'a\nb\n' },
    '````diff\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n-b\n+c\n````\n',
    { files: { x: 'a\nc\n' } },
  ],
  [
    'r1 a blank line between hunks the counts take',
    { 'f.js': 'function a() {\n  x\n}\n\nfunction b() {\n  p\n  q\n  r\n}\n' },
    '--- a/f.js\n+++ b/f.js\n@@ -1,4 +1,4 @@\n function a() {\n-  x\n+  X\n }\n\n@@ -6,3 +6,3 @@\n   p\n-  q\n+  Q\n   r\n',
    'main-applies',
  ],
  // Review round 2.
  [
    'r2 a dropped file header, a blank line in its place',
    { f: 'x\n}\n', g: 'y\n}\n' },
    '--- a/f\n+++ b/f\n@@ -1,1 +1,1 @@\n-x\n+X\n\n@@ -2,1 +2,1 @@\n-}\n+};\n',
    'main-rejects',
  ],
  [
    'r2 a `\\section` line after a body',
    { 'd.tex': 'a\nb\n\\section{x}\nmore\n' },
    '--- a/d.tex\n+++ b/d.tex\n@@ -1,3 +1,3 @@\n a\n-b\n+c\n\\section{x}\n',
    'main-rejects',
  ],
  [
    'r2 a `\\section` line after a body, miscounted',
    { 'd.tex': 'a\nb\n\\section{x}\nmore\n' },
    '--- a/d.tex\n+++ b/d.tex\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n\\section{x}\n-more\n',
    'main-rejects',
  ],
  [
    'r2 an unsigned format-patch series whose message has bullets (git 2.50.1)',
    { x: 'a\nb\n', y: 'p\n' },
    'From 000f90d586a227b338c6d33efea8b2e4086a3f4d Mon Sep 17 00:00:00 2001\nFrom: t <t@t>\nDate: Sun, 20 Dec 2026 19:13:01 +0100\nSubject: [PATCH 1/2] first\n\n---\n x | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n\ndiff --git a/x b/x\nindex 422c2b7..f21fa3b 100644\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-a\n+A\n b\n\nFrom 6882e03060361d6e2c388d9be0f00897627e2c46 Mon Sep 17 00:00:00 2001\nFrom: t <t@t>\nDate: Sun, 20 Dec 2026 19:13:02 +0100\nSubject: [PATCH 2/2] second\n\n- bullet one\n- bullet two\n---\n y | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n\ndiff --git a/y b/y\nindex 1a9cc2b..52c184f 100644\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-p\n+P\n',
    'main-applies',
  ],
  [
    'r2 two fenced patches, bullets between',
    { x: 'a\n', y: 'b\n' },
    `${tick}diff\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+A\n${tick}\n\n- changed x\n\n${tick}diff\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-b\n+B\n${tick}\n`,
    'main-applies',
  ],
  [
    'r2 two fenced patches, miscounted: prose between',
    { x: 'a\n', y: 'b\n' },
    `${tick}diff\n--- a/x\n+++ b/x\n@@ -1,2 +1 @@\n-a\n+A\n${tick}\n\n- changed x\n\n${tick}diff\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-b\n+B\n${tick}\n`,
    'main-rejects',
  ],
  // Review round 3.
  [
    'r3 `-- a/y` stands before the hunk: still two readings, one file each — ambiguous',
    { x: '-- a/y\nhead\n', y: 'old\n' },
    '--- a/x\n+++ b/x\n@@ -2 +2 @@\n-head\n+HEAD\n--- a/y\n+++ b/y\n@@ -1,3 +1 @@\n-old\n+NEW\n',
    twoWays('--- a/y', '@@ -2 +2 @@', 'x'),
  ],
  [
    'r3 unfenced, two code fences stripped, an edit after them',
    { 'R.md': `text\n${tick}\ncode\n${tick}\nold\nend\n` },
    `--- a/R.md\n+++ b/R.md\n@@ -1,6 +1,6 @@\n text\n${tick}\n code\n${tick}\n-old\n+new\n end\n`,
    'main-rejects',
  ],
  [
    'r3 a stripped fence of the file "closes" a fenced patch, edits then the next file',
    { 'R.md': `text\n${tick}\nold\nend\n`, g: 'x\ny\n' },
    `${tick}diff\n--- a/R.md\n+++ b/R.md\n@@ -1,4 +1,4 @@\n text\n${tick}\n-old\n+new\n end\n--- a/g\n+++ b/g\n@@ -1,2 +1,2 @@\n x\n-y\n+Y\n${tick}\n`,
    'main-rejects',
  ],
  [
    'r3 a hunk with no body under a header that counts additions',
    { f: 'a\nb\nc\nd\ne\n' },
    '--- a/f\n+++ b/f\n@@ -1,0 +2,2 @@\n@@ -4,1 +6,1 @@\n-d\n+D\n',
    'main-rejects',
  ],
  [
    'r3 a creation cut off',
    { f: 'a\n' },
    '--- /dev/null\n+++ b/new\n@@ -0,0 +1,3 @@\n',
    'main-rejects',
  ],
  [
    'r3 counts up to an empty line, a context line after it: the hunk goes on',
    { 'f.py': 'def f():\n    return 1\n\ndef g():\n    pass\n' },
    '--- a/f.py\n+++ b/f.py\n@@ -1,2 +1,2 @@\n def f():\n-    return 1\n+    return 2\n\n def g():\n-    pass\n+    return 3\n',
    { files: { 'f.py': 'def f():\n    return 2\n\ndef g():\n    return 3\n' } },
  ],
  ['r3 D blank, context, edit', x3, `${h3}\n c\n-d\n+D\n`, { files: { x: 'a\nB\n\nc\nD\ne\n' } }],
  [
    'r3 D context, blank, context, edit',
    x3,
    `${h3} \n\n c\n-d\n+D\n`,
    mismatch('@@ -1,2 +1,2 @@', 'x'),
  ],
  [
    'r3 D blank, blank, context, edit',
    x3,
    `${h3}\n\n c\n-d\n+D\n`,
    mismatch('@@ -1,2 +1,2 @@', 'x'),
  ],
  [
    'r3 D blank, context, context, addition',
    x3,
    `${h3}\n c\n d\n+X\n`,
    { files: { x: 'a\nB\n\nc\nd\nX\ne\n' } },
  ],
  [
    'r3 D blank, marker, edit',
    x3,
    `${h3}\n\\ No newline at end of file\n-d\n`,
    mismatch('@@ -1,2 +1,2 @@', 'x'),
  ],
  ['r3 N-a blank, blank, edit', x3, `${h3}\n\n-d\n`, mismatch('@@ -1,2 +1,2 @@', 'x')],
  ['r3 N-a blank, blank, hunk', x3, `${h3}\n\n@@ -5 +5 @@\n-d\n+D\n`, 'main-rejects'],
  ['r3 N-a blank, pure insertion', x3, `${h3}\n@@ -5,0 +6 @@\n+D\n`, 'main-rejects'],
  // Review round 4, unfixed at ae5e961e0.
  [
    'r4 1 a stripped `diff -u a b` line of the file in a code block, edits after it',
    { 'run.md': `Run:\n${tick}\ndiff -u a b\n${tick}\nold\n` },
    `--- a/run.md\n+++ b/run.md\n@@ -1,9 +1,9 @@\n Run:\n ${tick}\ndiff -u a b\n ${tick}\n-old\n+new\n`,
    'main-rejects',
  ],
  [
    'r4 2 a deleted `--` line, the only edit after a stripped context line',
    { 'n.md': `Install:\n${tick}sh\n--\n` },
    `--- a/n.md\n+++ b/n.md\n@@ -1,3 +1,3 @@\n Install:\n${tick}sh\n---\n`,
    'main-rejects',
  ],
  [
    'r4 3 a pure-insertion hunk, then a `--- a/y`/`+++ b/z` pair: both fit — ambiguous',
    { x: 'top\n-- a/y\np\n', y: 'p\n' },
    '--- a/x\n+++ b/x\n@@ -1,0 +2,9 @@\n+ins\n--- a/y\n+++ b/z\n@@ -1 +1 @@\n-p\n+P\n',
    {
      refused:
        'patch-hunk-ambiguous: line "--- a/y" after hunk @@ -1,0 +2,9 @@ reads two ways in x (a line of the file, or the patch\'s own) — ambiguous',
    },
  ],
  [
    'r4 3 the same pair, the deletion not in the file: the next file',
    { x: 'top\np\n', y: 'p\n' },
    '--- a/x\n+++ b/x\n@@ -1,0 +2,9 @@\n+ins\n--- a/y\n+++ b/z\n@@ -1 +1 @@\n-p\n+P\n',
    { files: { x: 'top\nins\np\n', z: 'P\n' } },
  ],
  [
    'r4 3 the same pair after context, only the deletion reading fits: never the hunk into this file',
    { x: 'top\n-- a/y\np\n', y: 'q\n' },
    '--- a/x\n+++ b/x\n@@ -1,1 +1,9 @@\n top\n+ins\n--- a/y\n+++ b/z\n@@ -3 +3 @@\n-p\n+P\n',
    twoWays('--- a/y', '@@ -1,1 +1,9 @@', 'x'),
  ],
  // Review of the two passes, round 1: a `+`/`-` line that is also a line of its file.
  [
    'x1 a `+` bullet of the file, context that lost its space: an addition, or the line kept',
    { 'l.md': '# List\n+ one\n+ two\n' },
    '--- a/l.md\n+++ b/l.md\n@@ -1,2 +1,2 @@\n-# List\n+# Items\n+ one\n',
    twoWays('+ one', '@@ -1,2 +1,2 @@', 'l.md'),
  ],
  [
    'x1 a `-` line of the file, context that lost its space: a deletion elsewhere, or the line kept',
    { 'd.md': '-b\nc\nb\nc\n' },
    '--- a/d.md\n+++ b/d.md\n@@ -1,2 +1,2 @@\n-b\n-c\n+C\n',
    twoWays('-b', '@@ -1,2 +1,2 @@', 'd.md'),
  ],
  [
    'x1 a `+` line of the file elsewhere, kept by the other reading nowhere: the addition',
    { 'l.md': '+ one\n# List\nend\n' },
    '--- a/l.md\n+++ b/l.md\n@@ -2,2 +2,9 @@\n-# List\n+# Items\n+ one\n end\n',
    { files: { 'l.md': '+ one\n# Items\n one\nend\n' } },
  ],
  // Review of the two passes, round 3.
  [
    'x3 a fence of the file that lost its space, the closing fence missing: as context, another block',
    { f: '~~~\ncode\nZZZ\n~~~\ncode\n~~~\n' },
    '~~~\n--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n-~~~\n+```\n code\n~~~\n',
    twoWays('~~~', '@@ -1,3 +1,3 @@', 'f'),
  ],
  [
    'x3 a fenced patch of a file holding the fence line: both readings land the same',
    { 'R.md': `Install:\n${tick}sh\nnpm i\n${tick}\n` },
    `${tick}diff\n${rHead}@@ -1,9 +1,9 @@\n Install:\n ${tick}sh\n-npm i\n+pnpm i\n${tick}\n`,
    { files: { 'R.md': `Install:\n${tick}sh\npnpm i\n${tick}\n` } },
  ],
  [
    'x3 a closing fence of two characters',
    { f: 'a\nb\n' },
    `${tick}diff\n--- a/f\n+++ b/f\n@@ -1,9 +1,9 @@\n-a\n+A\n b\n${tick}~~~\n`,
    'main-rejects',
  ],
  [
    'x3 two lines of the file read two ways: ambiguous unplanned',
    { f: 'a\n x\n y\nb\na\n- x\n- y\n' },
    '--- a/f\n+++ b/f\n@@ -1,9 +1,9 @@\n-a\n+A\n- x\n- y\n',
    twoWays('- x', '@@ -1,9 +1,9 @@', 'f'),
  ],
  [
    'x3 a trailing blank line only the context reading places: it',
    { f: 'a\n\nb\na\nc\n' },
    '--- a/f\n+++ b/f\n@@ -9,9 +9,9 @@\n-a\n+A\n\n',
    { files: { f: 'A\n\nb\na\nc\n' } },
  ],
  [
    'x3 a closing fence of the file under a header counting no old line: ambiguous',
    { 'f.ts': `a\n${tick}\nb\n` },
    `${tick}\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +2,9 @@\n+new\n${tick}\n`,
    twoWays(tick, '@@ -1,0 +2,9 @@', 'f.ts'),
  ],
  // Review of the two passes, round 4: a header counting no old line over a body that, read the
  // other way, has one — the number reads two ways, which is a reading unsettled, not absent.
  [
    "x4 a doc's own diff, a `+` context line that lost its space, a pure-insertion header",
    { 'docs/x.md': `Example:\n\n${tick}diff\n-const a = 1;\n+const a = 2;\n${tick}\n` },
    '--- a/docs/x.md\n+++ b/docs/x.md\n@@ -4,0 +5,1 @@\n+const a = 2;\n++const b = 3;\n',
    twoWays('+const a = 2;', '@@ -4,0 +5,1 @@', 'docs/x.md'),
  ],
  [
    'x4 the same with a Markdown `+` list',
    { 'l.md': '# List\n+ apple\n+ banana\n' },
    '--- a/l.md\n+++ b/l.md\n@@ -2,0 +3,1 @@\n+ banana\n++ cherry\n',
    twoWays('+ banana', '@@ -2,0 +3,1 @@', 'l.md'),
  ],
  // Critic of the two-pass design (2026-12-20).
  [
    'c1 a trailing run of two blank lines: one may be context, which places the hunk elsewhere',
    { 'g.py': G_PY },
    `${tick}diff\n--- a/g.py\n+++ b/g.py\n@@ -2,9 +2,9 @@\n     for i in items:\n-        log(i)\n+        log(i, 'g')\n\n\n${tick}\n`,
    twoWays('', '@@ -2,9 +2,9 @@', 'g.py'),
  ],
  [
    'c1 an empty and a tab-only trailing line',
    { x: 'a\nb\nc\na\nb\n\nd\n' },
    '--- a/x\n+++ b/x\n@@ -1,9 +1,9 @@\n a\n-b\n+B\n\n\t\n',
    twoWays('', '@@ -1,9 +1,9 @@', 'x'),
  ],
  [
    'c2 a zero old count written `00`: its number reads two ways',
    { 'c.js': 'a\n}\n}\n' },
    '--- a/c.js\n+++ b/c.js\n@@ -2,00 +3,5 @@\n+  b\n }\n',
    'main-rejects',
  ],
  [
    "c3 a doc's diff example whose context lost its space: never a diff of another file",
    { 'guide.md': 'To change q:\n--- a/q\n+++ b/q\n@@ -1 +1 @@\n-x\n+y\n', q: 'x\n' },
    '--- a/guide.md\n+++ b/guide.md\n@@ -1,6 +1,6 @@\n-To change q:\n+To change file q:\n--- a/q\n+++ b/q\n@@ -1 +1 @@\n-x\n+y\n',
    twoWays('--- a/q', '@@ -1,6 +1,6 @@', 'guide.md'),
  ],
  [
    'c4 a blank line between files, as context, moves a counted hunk: ambiguous',
    { 'g.py': G_PY, 'README.md': '# T\n\nold\n' },
    "--- a/g.py\n+++ b/g.py\n@@ -2,2 +2,2 @@\n     for i in items:\n-        log(i)\n+        log(i, 'f')\n\n--- a/README.md\n+++ b/README.md\n@@ -3,5 +3,5 @@\n-old\n+new\n",
    twoWays('', '@@ -2,2 +2,2 @@', 'g.py'),
  ],
  [
    'c4 the same before a `diff --git` line',
    { 'g.py': G_PY, 'README.md': '# T\n\nold\n' },
    "diff --git a/g.py b/g.py\n--- a/g.py\n+++ b/g.py\n@@ -2,2 +2,2 @@\n     for i in items:\n-        log(i)\n+        log(i, 'f')\n\ndiff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -3,5 +3,5 @@\n-old\n+new\n",
    twoWays('', '@@ -2,2 +2,2 @@', 'g.py'),
  ],
  [
    'c4 a blank line between files that, as context, lands the same',
    x,
    `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n }\n\n${yHead}@@ -3,9 +3 @@\n-old line\n+new line\n`,
    { files: { 'x.ts': x10, 'y.md': yNew } },
  ],
  // Lines a stripped space turns into the patch's own: both readings tried.
  [
    'an `@@` line of the file that lost its space: both readings fit — ambiguous',
    { 'p.diff': 'k\n@@ -1,0 +1 @@\nk\n' },
    '--- a/p.diff\n+++ b/p.diff\n@@ -1,9 +1,9 @@\n k\n@@ -1,0 +1 @@\n+add\n',
    {
      refused:
        'patch-hunk-ambiguous: line "@@ -1,0 +1 @@" after hunk @@ -1,9 +1,9 @@ reads two ways in p.diff (a line of the file, or the patch\'s own) — ambiguous',
    },
  ],
  [
    'a `\\ No newline` line of the file that lost its space, not at its end',
    { 'n.txt': 'a\n\\ No newline at end of file\nb\n' },
    '--- a/n.txt\n+++ b/n.txt\n@@ -1,9 +1,9 @@\n-a\n+A\n\\ No newline at end of file\n',
    {
      refused:
        'patch-hunk-ambiguous: line "\\ No newline at end of file" after hunk @@ -1,9 +1,9 @@ reads two ways in n.txt (a line of the file, or the patch\'s own) — ambiguous',
    },
  ],
  [
    'a `diff --git` line of the file that lost its space, a body after it',
    { 'p.md': 'k\ndiff --git a/q b/q\nold\n' },
    '--- a/p.md\n+++ b/p.md\n@@ -1,9 +1,9 @@\n k\ndiff --git a/q b/q\n-old\n+new\n',
    'main-rejects',
  ],
  [
    'a bare `diff --git` line at the end: no file diff without its pair',
    { 'p.md': 'k\ndiff --git a/q b/q\n' },
    '--- a/p.md\n+++ b/p.md\n@@ -1,9 +1,9 @@\n-k\n+K\ndiff --git a/q b/q\n',
    'main-rejects',
  ],
  [
    'a lone `+++` line after a body',
    { x: 'a\n' },
    '--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n-a\n+A\n+++ b\n',
    'main-rejects',
  ],
  [
    'a `--- x`/`+++ y` pair with no `@@` after it, the deletion in the file',
    { x: 'a\n-- b\nc\n' },
    '--- a/x\n+++ b/x\n@@ -1,9 +1,9 @@\n-a\n+A\n--- b\n+++ B\n c\n',
    'main-rejects',
  ],
];

describe('the cases of the first design (#683): reject, or the right file', () => {
  it.each(CASES)('%s', async (_name, tree, patch, expected) => {
    const before = mainResult(tree, patch);
    if (expected === 'main-applies') {
      expect(before).toHaveProperty('files');
      expect(await apply(tree, patch)).toEqual(before);
    } else if (expected === 'main-rejects') {
      expect(await apply(tree, patch)).toEqual({ error: mainError(tree, patch) });
    } else if ('refused' in expected) {
      expect(before).toBe('malformed');
      expect(await apply(tree, patch)).toEqual({
        error: mainError(tree, patch),
        refused: expected.refused,
      });
    } else {
      expect(before).toBe('malformed');
      expect(await apply(tree, patch)).toEqual(expected);
    }
  });
});

// ── Generated: strict-grammar patches with wrong counts against main on the right ones ──────────

function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
  };
}
type Rand = ReturnType<typeof random>;

// File lines, the patch's own structure among them: stripped of their context space, each reads as
// a line of the patch.
const WORDS = [
  'a',
  'b',
  'c',
  'x',
  '',
  'if (x) {',
  '}',
  '  z',
  '\t',
  tick,
  'diff -u a b',
  'diff --git a/g.ts b/g.ts',
  '@@ -1 +1 @@',
  '\\ No newline at end of file',
  '-- a/g.ts',
  '+ item',
  '- item',
];
// Lines outside the second grammar, wherever they stand.
const FOREIGN = [
  'text',
  'Index: f.ts',
  '=====',
  'diff -u old new',
  '## Notes',
  'Done.',
  '@@ invalid @@',
  '@@ @@',
  '+++ b/lone.ts',
  'From 1 Mon Sep 17 00:00:00 2001',
];

/**
 * Every branch of the second pass's body state, as the text a context line leaves when it loses its
 * leading space: the alphabet the strip-a-space property draws from (`generateStripped`). Complete
 * because it is that state's branch list — a new branch in `patch-recount.ts` without a row here
 * leaves its registration unproven (the mutant check below). `adds`: the body writes this addition
 * right after the line, so the two read as a `---`/`+++` pair.
 */
const TERMINALS: readonly {
  readonly kind: string;
  readonly line: string;
  readonly adds?: string;
}[] = [
  { kind: 'hunk header', line: '@@ -1,2 +1,2 @@' },
  { kind: 'hunk header, no counts', line: '@@ -1 +1 @@' },
  { kind: 'pair', line: '--- a/g.ts', adds: '++ b/g.ts' },
  { kind: 'old file header alone', line: '--- x' },
  { kind: 'new file header alone', line: '+++ y' },
  { kind: 'diff --git', line: 'diff --git a/g.ts b/g.ts' },
  { kind: 'git header line', line: 'index 1..2 100644' },
  { kind: 'git header line, creation', line: 'new file mode 100644' },
  { kind: 'fence', line: tick },
  { kind: 'fence, longer', line: '````' },
  { kind: 'fence, tildes', line: '~~~' },
  { kind: 'fence, info string', line: '```ts' },
  { kind: 'marker', line: '\\ No newline at end of file' },
  { kind: 'marker, other text', line: '\\ note' },
  { kind: 'addition', line: '+text' },
  { kind: 'deletion', line: '-text' },
  { kind: 'empty line', line: '' },
  { kind: 'blank, tab-led', line: '\t' },
];
/**
 * Window lines around a terminal: no structure of their own, no leading space. An empty line among
 * them lets a trailing blank run read as context too — a second line that reads two ways.
 */
const PLAIN = ['a', 'b', 'c', 'x', 'if (x) {', '}', ''];

interface Generated {
  readonly files: Record<string, string>;
  /** Right counts, no fence: what the patch asks, read by main. */
  readonly truth: string;
  /** The trailing blank run's two readings: without it, and with it as the last hunk's context. */
  readonly tail?: readonly [string, string] | 'reject' | 'ambiguous';
  readonly patch: string;
  readonly kind: 'clean' | 'foreign' | 'after-fence' | 'stripped';
  /** `stripped`: the line that lost its space. */
  readonly stripped?: string;
  /** `stripped`: which terminal it reads as, and where it stood. */
  readonly terminal?: string;
}

/**
 * A patch whose text is right but for one context line that lost its leading space, that line
 * reading as each terminal of the body state, at the start, middle or end of a hunk, in the last
 * hunk or not, bare or fenced (the closing fence sometimes missing, so a stripped fence line of the
 * file stands where it would).
 */
function generateStripped(rand: Rand): Generated {
  const terminal = rand.pick(TERMINALS);
  // A hunk of context and additions only, its header counting no old line (what a model writes for
  // an insertion): read as structure the line leaves no old line, read as context it leaves one —
  // a reading the grammar refuses, unsettled rather than absent (review round 4).
  const insertion = rand.chance(0.25);
  // A `diff --git` line only reads as structure before a file header: there, with one after it.
  const place = insertion
    ? 'start'
    : terminal.kind === 'diff --git'
      ? 'end'
      : rand.pick(['start', 'middle', 'end'] as const);
  const length = insertion ? 1 : rand.int(place === 'middle' ? 3 : 2, 4);
  const at = place === 'start' ? 0 : place === 'end' ? length - 1 : rand.int(1, length - 2);
  const prefix = Array.from({ length: rand.int(0, 3) }, () => rand.pick(PLAIN));
  // A decoy: the window without the terminal line, before it, carrying the header's numbers. A
  // reading that takes the line for structure drops it from the body and fits here instead, so the
  // two readings differ — what each registration has to catch.
  const decoy = rand.chance(0.5);
  // A hunk header reads as one over the lines after it: its numbers name where they are.
  const after = prefix.length + (decoy ? length - 1 : 0) + at + 2;
  const line = terminal.kind.startsWith('hunk header')
    ? terminal.line.replace(/-\d+(,\d+)? \+\d+(,\d+)?/, `-${after}$1 +${after}$2`)
    : terminal.line;
  const window = Array.from({ length }, (_, k) => (k === at ? line : rand.pick(PLAIN)));
  const body: string[] = [];
  let old = 0;
  let fresh = 0;
  for (const [k, each] of window.entries()) {
    if (k === at) {
      // The terminal, written as git writes context (an empty line too: the space is the point).
      body.push(` ${each}`);
      old++;
      fresh++;
      if (terminal.adds !== undefined) {
        body.push(`+${terminal.adds}`);
        fresh++;
      }
      continue;
    }
    // An edit before the terminal for `end`, after it for `start`, both sides for `middle`.
    const edit = place === 'middle' ? true : place === 'start' ? k > at : k < at;
    if (edit && rand.chance(0.8)) {
      body.push(`-${each}`);
      old++;
      if (rand.chance(0.8)) {
        body.push(`+${each.toUpperCase()}`);
        fresh++;
      }
    } else {
      body.push(` ${each}`);
      old++;
      fresh++;
    }
  }
  if (insertion)
    for (let n = rand.int(1, 2); n > 0; n--) {
      body.push(`+new${n}`);
      fresh++;
    }
  if (!body.some((each) => /^[-+]/.test(each))) return generateStripped(rand);
  const suffix = Array.from({ length: rand.int(0, 3) }, () => rand.pick(PLAIN));
  // Lines f.ts and g.ts share: a hunk the other reading moves to g.ts fits there too.
  const shared = Array.from({ length: 3 }, () => rand.pick(PLAIN));
  // A pair or a `diff --git` line reads as g.ts's header: the hunk after it then goes to g.ts.
  const toG = terminal.adds !== undefined || terminal.kind === 'diff --git';
  const second = toG || rand.chance(0.3);
  const fLines = [
    ...prefix,
    ...(decoy ? window.filter((_, k) => k !== at) : []),
    ...window,
    ...suffix,
    ...(second ? shared : []),
  ];
  const files: Record<string, string> = {
    'f.ts': `${fLines.join('\n')}\n`,
    'g.ts': `${(second ? shared : Array.from({ length: rand.int(2, 5) }, () => rand.pick(PLAIN))).join('\n')}\n`,
  };
  const from = prefix.length + 1;
  const header = `@@ -${from},${old} +${from},${fresh} @@`;
  const sharedAt = fLines.length - shared.length + 1;
  const next = [
    `@@ -${sharedAt},3 +${sharedAt},3 @@`,
    ` ${shared[0]}`,
    `-${shared[1]}`,
    `+${(shared[1] ?? '').toUpperCase()}`,
    ` ${shared[2]}`,
  ];
  // The hunk over the shared block: of f.ts, or (`diff --git`) of g.ts behind its own header.
  const sections =
    terminal.kind === 'diff --git'
      ? [
          ['--- a/f.ts', '+++ b/f.ts', header, ...body],
          ['--- a/g.ts', '+++ b/g.ts', ...next],
        ]
      : [['--- a/f.ts', '+++ b/f.ts', header, ...body, ...(second ? next : [])]];
  const render = (wrong: boolean) =>
    sections
      .flat()
      .map((each) =>
        wrong && each.startsWith('@@ ') ? miscount(rand, each, insertion && each === header) : each,
      );
  const truthLines = render(false);
  const lines = render(true);
  const k = lines.findIndex((each, index) => index > 0 && each === ` ${line}`);
  if (k < 0) return generateStripped(rand);
  lines[k] = line;
  // A trailing blank line too: a second line that reads two ways, which rejects unplanned.
  if (rand.chance(0.25)) lines.push('');
  if (rand.chance(0.4)) {
    const mark = rand.pick([tick, '~~~', '````']);
    lines.unshift(`${mark}${rand.pick(['diff', '', 'patch'])}`);
    // Sometimes no closing fence: a stripped fence line of the file may stand where it would.
    if (rand.chance(0.6)) lines.push(mark);
  }
  return {
    files,
    truth: `${truthLines.join('\n')}\n`,
    patch: `${lines.join('\n')}\n`,
    kind: 'stripped',
    stripped: line,
    terminal: `${terminal.kind} (${place})`,
  };
}

function generate(rand: Rand): Generated {
  const files: Record<string, string> = {};
  for (const name of ['f.ts', 'g.ts', 'h.ts'])
    files[name] = `${Array.from({ length: rand.int(3, 12) }, () => rand.pick(WORDS)).join('\n')}\n`;
  const sections: { name: string; git: boolean; hunks: string[][] }[] = [];
  for (const name of ['f.ts', 'g.ts', 'h.ts'].slice(0, rand.int(1, 3))) {
    const lines = (files[name] ?? '').split('\n').slice(0, -1);
    const hunks: string[][] = [];
    let cursor = 0;
    for (let count = rand.int(1, 3); count > 0 && cursor < lines.length; count--) {
      const start = rand.int(cursor, Math.min(lines.length - 1, cursor + 3));
      const before = rand.int(0, Math.min(2, start - cursor));
      const changed = rand.int(0, Math.min(2, lines.length - start));
      const after = rand.int(0, Math.min(2, lines.length - start - changed));
      const added = rand.int(changed === 0 ? 1 : 0, 2);
      const from = start - before;
      const context = (line: string) => (line === '' && rand.chance(0.3) ? '' : ` ${line}`);
      const body = [
        ...lines.slice(from, start).map(context),
        ...lines.slice(start, start + changed).map((line) => `-${line}`),
        ...Array.from({ length: added }, (_, k) => `+new${k}`),
        ...lines.slice(start + changed, start + changed + after).map(context),
      ];
      const old = before + changed + after;
      hunks.push([
        `@@ -${old === 0 ? from : from + 1},${old} +1,${before + added + after} @@`,
        ...body,
      ]);
      cursor = start + changed + after + 1;
    }
    if (hunks.length) sections.push({ name, git: rand.chance(0.3), hunks });
  }
  if (sections.length === 0) return generate(rand);
  // Empty context written empty before the next file's header joins that file's trailing blank
  // run (the c4 rows hold it); here it is written as git does, a space.
  for (const section of sections.slice(0, -1)) {
    const body = section.hunks.at(-1) ?? [];
    for (let k = body.length - 1; k > 0 && body[k] === ''; k--) body[k] = ' ';
  }
  const render = (wrong: boolean) =>
    sections.flatMap((section) => [
      ...(section.git
        ? [`diff --git a/${section.name} b/${section.name}`, 'index 1..2 100644']
        : []),
      `--- a/${section.name}`,
      `+++ b/${section.name}`,
      ...section.hunks.flatMap(([header = '', ...body]) => [
        wrong && rand.chance(0.8) ? miscount(rand, header) : header,
        ...body,
      ]),
    ]);
  const truthLines = render(false);
  const truth = `${truthLines.join('\n')}\n`;
  const kind = rand.pick([
    'clean',
    'clean',
    'clean',
    'foreign',
    'after-fence',
    'stripped',
  ] as const);
  if (kind === 'stripped') return generateStripped(rand);
  const lines = render(true);
  const tail = rand.chance(0.3)
    ? Array.from({ length: rand.int(1, 3) }, () => rand.pick(['', '', '\t', '\r']))
    : [];
  // Empty context lines written empty at the end join the trailing blank run.
  let drop = 0;
  while (truthLines[truthLines.length - 1 - drop] === '') drop++;
  const lastOld = Number(
    /^@@ -\d+,(\d+)/.exec(truthLines.findLast((line) => line.startsWith('@@ ')) ?? '')?.[1],
  );
  // A pure insertion: the run is no body. Its old lines all in the run: its number reads two ways.
  // A run of several lines, its first one in the file: ambiguous (any of them may be context).
  const runFirst = drop > 0 ? '' : (tail[0] ?? '');
  const several =
    drop + tail.length > 1 &&
    (files[sections.at(-1)?.name ?? ''] ?? '').split('\n').includes(runFirst);
  const readings =
    lastOld === drop && drop > 0
      ? 'reject'
      : lastOld > 0 && several
        ? 'ambiguous'
        : lastOld > 0 && drop + tail.length > 1
          ? ([adjustLast(truthLines, drop, []), adjustLast(truthLines, drop, [])] as const)
          : lastOld > 0 && drop + tail.length > 0
            ? ([
                adjustLast(truthLines, drop, []),
                adjustLast(
                  truthLines,
                  0,
                  tail.map((line) => ` ${line}`),
                ),
              ] as const)
            : undefined;
  lines.push(...tail);
  const fence = kind === 'after-fence' || rand.chance(0.3);
  if (fence) {
    const mark = rand.pick([tick, '````', '~~~']);
    lines.unshift(...(rand.chance(0.3) ? [''] : []), `${mark}${rand.pick(['diff', '', 'patch'])}`);
    lines.push(mark, ...(rand.chance(0.3) ? [''] : []));
  }
  if (kind === 'foreign') lines.splice(rand.int(0, lines.length), 0, rand.pick(FOREIGN));
  if (kind === 'after-fence') lines.push(rand.pick(FOREIGN));
  let patch = `${lines.join('\n')}\n`;
  // No final newline (a trailing blank run, if any, kept).
  if (rand.chance(0.1) && readings === undefined) patch = patch.replace(/\n+$/, '');
  return { files, truth, tail: readings, patch, kind };
}

/**
 * Wrong counts; the old count keeps being zero or not (else its number reads two ways), unless the
 * caller asks for the zero shape (`insertion`). Every shape the grammar takes: both counts, neither
 * (`@@ -a +c @@`), one side only, a zero old count, a zero new count (a body of deletions, from the
 * generator itself).
 */
function miscount(rand: Rand, header: string, insertion = false): string {
  return header.replace(/^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/, (_, a, b, c, d) => {
    const wrong = (n: string) => String(Math.max(1, Number(n) + rand.pick([-2, -1, 1, 2, 5])));
    // A model's insertion header over a body whose first line is context: no old line counted.
    if (insertion) return `@@ -${Math.max(0, Number(a) - 1)},0 +${c},${wrong(d)} @@`;
    if (b === '0') return `@@ -${a},0 +${c},${wrong(d)} @@`;
    if (rand.chance(0.2)) return `@@ -${a} +${c} @@`;
    if (rand.chance(0.2))
      return rand.chance(0.5) ? `@@ -${a} +${c},${wrong(d)} @@` : `@@ -${a},${wrong(b)} +${c} @@`;
    return `@@ -${a},${wrong(b)} +${c},${wrong(d)} @@`;
  });
}

/** The last hunk of `lines` less its last `drop` lines (context), plus `extra` context lines. */
function adjustLast(lines: readonly string[], drop: number, extra: readonly string[]): string {
  const out = [...lines.slice(0, lines.length - drop), ...extra];
  const delta = extra.length - drop;
  const at = out.findLastIndex((line) => line.startsWith('@@ '));
  out[at] = (out[at] ?? '').replace(/^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/, (_, a, b, c, d) => {
    const old = Number(b) + delta;
    const start =
      Number(b) === 0 && old > 0
        ? Number(a) + 1
        : Number(b) > 0 && old === 0
          ? Number(a) - 1
          : Number(a);
    return `@@ -${start},${old} +${c},${Number(d) + delta} @@`;
  });
  return `${out.join('\n')}\n`;
}

type Plan = { changes: unknown } | { code: string; text?: string; refused?: string };
function plan(engine: typeof planUnifiedPatch, files: Record<string, string>, patch: string): Plan {
  try {
    return { changes: engine(patch, (path) => files[path] ?? null) };
  } catch (error) {
    if (!(error instanceof ProjectToolError))
      return { code: (error as Error).name, text: (error as Error).message };
    const { cause } = error;
    if (!(cause instanceof ProjectToolError)) return { code: error.code, text: error.message };
    return { code: error.code, refused: cause.code, text: cause.message };
  }
}
const code = (outcome: Plan) =>
  'code' in outcome
    ? { code: outcome.code, ...(outcome.refused ? { refused: outcome.refused } : {}) }
    : outcome;
/** A second reading refused: main's error stands, the refusal its cause. */
const refused = (outcome: Plan): Plan =>
  'code' in outcome && outcome.code !== 'patch-malformed'
    ? { code: 'patch-malformed', refused: outcome.code }
    : outcome;

const SEEDS = 20;
const COUNT = 1000;
const generated = Array.from({ length: SEEDS }, (_, seed) => {
  const rand = random(seed + 1);
  return Array.from({ length: COUNT }, () => generate(rand));
}).flat();

// Each two-way registration of `patch-recount.ts` (the `@@` line, the `---`/`+++` pair, the
// `diff --git` line, the `\ ` marker, a `-`/`+` edit line, a trailing blank run, the closing fence)
// and each place `planSecond` turns one into ambiguous (`none`, the two readings differing, a
// reading the grammar refuses to read) reds the property below when removed — checked by hand
// against the mutants, 2026-12-20. Two guards it cannot reach, because there the unstripped patch itself
// rejects and the property is then silent, are held by a row each: two lines that read two ways
// (`x3 two lines of the file read two ways`) and the one-reading branch of a trailing blank run
// (`x3 a trailing blank line only the context reading places`).
describe('second pass, generated (#683)', () => {
  it(`${SEEDS * COUNT} patches: main's result unless malformed; else the recount's`, () => {
    const failures: string[] = [];
    const seen = new Map<string, number>();
    const count = (name: string) => seen.set(name, (seen.get(name) ?? 0) + 1);
    for (const input of generated) {
      const head = plan(planUnifiedPatch, input.files, input.patch);
      const before = plan(main.planUnifiedPatch, input.files, input.patch);
      const fail = (why: string, expected: unknown) =>
        failures.push(
          `${why}: ${JSON.stringify(input)} head=${JSON.stringify(head)} expected=${JSON.stringify(expected)}`,
        );
      const truth = plan(main.planUnifiedPatch, input.files, input.truth);
      if (input.kind === 'stripped') {
        // A context line lost its space: the second pass rejects, or gives what the patch asked.
        // Where pass 1 reads the stripped patch and applies it (a `\ ` line taken for a marker, a
        // line that ends a hunk's tail — main's known limitations, ADR-0582 §3), the result is
        // main's: the pass-1 branch below asserts it unchanged, and the property is silent.
        const first = 'changes' in before;
        const wrong =
          'changes' in head && 'changes' in truth && JSON.stringify(head) !== JSON.stringify(truth);
        if (wrong && !first) fail(`stripped ${input.terminal}`, truth);
        if ('changes' in truth) {
          count(
            `stripped: ${first ? "main's own reading" : 'changes' in head ? 'applied as asked' : 'rejected'}`,
          );
          count(`terminal: ${input.terminal?.replace(/ \(.*/, '')}`);
          count(`place: ${/\((\w+)\)/.exec(input.terminal ?? '')?.[1]}`);
        }
      }
      // Pass 1: whatever main applies, or rejects as other than malformed, keeps its result.
      if (!('code' in before && before.code === 'patch-malformed')) {
        if (JSON.stringify(head) !== JSON.stringify(before)) fail('pass 1', before);
        count('pass 1');
        continue;
      }
      if (input.kind === 'stripped') continue;
      if (input.kind === 'foreign' || input.kind === 'after-fence') {
        // Outside the grammar: main's rejection.
        if (JSON.stringify(head) !== JSON.stringify(before)) fail(input.kind, before);
        count(input.kind);
        continue;
      }
      // Clean: main's result on the right counts; a trailing blank run read both ways.
      let expected: Plan = truth;
      // An `@@` right after an empty line may be a hunk whose file header was dropped.
      if (input.tail === 'reject' || /\n\n@@ /.test(input.patch))
        expected = { code: 'patch-malformed' };
      else if (input.tail === 'ambiguous') expected = refused({ code: 'patch-hunk-ambiguous' });
      else if (input.tail) {
        const [without, as] = input.tail.map((text) =>
          plan(main.planUnifiedPatch, input.files, text),
        );
        if (without && as)
          expected =
            'changes' in without && 'changes' in as
              ? JSON.stringify(without) === JSON.stringify(as)
                ? without
                : refused({ code: 'patch-hunk-ambiguous' })
              : 'changes' in as
                ? as
                : without;
      }
      // A line of the patch's own that also reads as a line of its hunk's file (`--- a/g.ts`
      // after a hunk whose file has `-- a/g.ts`, an `@@ -1 +1 @@` header, the closing fence of a
      // file that holds that fence line): ambiguous may be right (both fit; the rows hold what
      // each reading gives).
      const named =
        'code' in head
          ? /^line "(.*)" after hunk .* reads two ways in (\S+) /.exec(head.text ?? '')
          : null;
      const twoWays =
        named !== null &&
        /^(--- a\/g\.ts|@@ -1 \+1 @@|diff --git a\/g\.ts b\/g\.ts|`{3,4}|~~~)$/.test(
          named[1] ?? '',
        ) &&
        (input.files[named[2] ?? ''] ?? '')
          .split('\n')
          .includes(
            (named[1] ?? '').startsWith('---') ? (named[1] ?? '').slice(1) : (named[1] ?? ''),
          );
      if (!twoWays && JSON.stringify(code(head)) !== JSON.stringify(code(refused(expected))))
        fail('clean', expected);
      count(`clean: ${'changes' in head ? 'applied' : twoWays ? 'two ways' : 'rejected'}`);
    }
    expect(failures.slice(0, 5)).toEqual([]);
    console.log('second pass, generated:', Object.fromEntries(seen));
    for (const name of [
      'pass 1',
      'foreign',
      'after-fence',
      'stripped: rejected',
      'stripped: applied as asked',
      'clean: applied',
      'clean: rejected',
    ])
      expect([name, (seen.get(name) ?? 0) > 10]).toEqual([name, true]);
    // Every branch of the body state, at every place in a hunk: the property drew from each.
    for (const { kind } of TERMINALS)
      expect([kind, (seen.get(`terminal: ${kind}`) ?? 0) > 10]).toEqual([kind, true]);
    for (const place of ['start', 'middle', 'end'])
      expect([place, (seen.get(`place: ${place}`) ?? 0) > 10]).toEqual([place, true]);
  }, 30_000);
});

describe('second pass cost: linear in the patch (#683)', () => {
  const N = 100_000;
  it('a body of N lines, N empty lines inside it, wrong counts', () => {
    const file = `${'a\n'.repeat(N)}${'\n'.repeat(N)}b\n`;
    const patch = `--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n${' a\n'.repeat(N)}${'\n'.repeat(N)}-b\n+B\n`;
    const started = performance.now();
    expect(planUnifiedPatch(patch, () => file)).toEqual([
      { path: 'x', action: 'write', content: `${'a\n'.repeat(N)}${'\n'.repeat(N)}B\n` },
    ]);
    // physical: observed 80 ms, margin 25× (M-series local 2026-12-20; quadratic: minutes)
    expect(performance.now() - started).toBeLessThan(2000);
  });
  it('N trailing tab-only lines: no body', () => {
    const patch = `--- a/x\n+++ b/x\n@@ -1,9 +1,9 @@\n-a\n+A\n${'\t\n'.repeat(N)}`;
    const started = performance.now();
    expect(planUnifiedPatch(patch, () => 'a\nb\n')).toEqual([
      { path: 'x', action: 'write', content: 'A\nb\n' },
    ]);
    // physical: observed 13 ms, margin 150× (M-series local 2026-12-20; quadratic: minutes)
    expect(performance.now() - started).toBeLessThan(2000);
  });
  it('N trailing empty lines: ambiguous unplanned', () => {
    const patch = `--- a/x\n+++ b/x\n@@ -1,${3 * N} +1,${3 * N} @@\n-a\n+A\n${'\n'.repeat(N)}`;
    const started = performance.now();
    expect(plan(planUnifiedPatch, { x: `a\n${'\n'.repeat(N)}` }, patch)).toMatchObject({
      refused: 'patch-hunk-ambiguous',
      text: expect.stringContaining('reads two ways in x'),
    });
    // physical: observed 31 ms, margin 60× (M-series local 2026-12-20; quadratic: minutes)
    expect(performance.now() - started).toBeLessThan(2000);
  });
  it('N / 10 files, each miscounted, no diff --git: every pair a second reading', () => {
    const names = Array.from({ length: N / 10 }, (_, k) => `f${k}`);
    const patch = names
      .map((name) => `--- a/${name}\n+++ b/${name}\n@@ -1,5 +1 @@\n-a\n+A\n`)
      .join('');
    const started = performance.now();
    const changes = planUnifiedPatch(patch, () => 'a\n-- a/f\n');
    expect(changes.length).toBe(names.length);
    // physical: observed 120 ms, margin 16× (M-series local 2026-12-20; quadratic: minutes)
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
