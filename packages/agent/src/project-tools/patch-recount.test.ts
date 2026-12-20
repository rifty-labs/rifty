import { describe, expect, it } from 'vitest';
import { memoryProject } from '../fixtures/memory-project.ts';
import { ProjectToolError, applyPatch } from './index.ts';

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
      'prose right after an unfenced body: could be a mangled body line',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\nThat is all.\n`,
      unexpected('That is all.', '@@ -4 +4 @@'),
    ],
    [
      'a body line that lost its prefix, edits after it',
      `${xHead}@@ -3,4 +3,4 @@\n function f() {\n-  return 1;\n+  return 10;\n}\n-\n+// end\n`,
      unexpected('}', '@@ -3,4 +3,4 @@'),
    ],
    [
      'a blank line between two hunks of one file',
      `${xHead}@@ -4 +4 @@\n-  return 1;\n+  return 10;\n\n@@ -8 +8 @@\n-  return 2;\n+  return 20;\n`,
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
      '1 a bare fence that lost its space, edits after it: the closing fence is left open',
      readme,
      `\`\`\`diff\n${rHead}@@ -2,3 +2,3 @@\n \`\`\`sh\n-npm i\n+pnpm i\n\`\`\`\n-x\n+y\n\`\`\`\n`,
      {
        error:
          'patch-malformed: malformed patch — unexpected line "```" inside hunk @@ -2,3 +2,3 @@',
      },
    ],
    [
      '1 a bare fence after an unfenced body: no fence to close',
      readme,
      `${rHead}@@ -3,1 +3,1 @@\n-npm i\n+pnpm i\n\`\`\`\n`,
      {
        error:
          'patch-malformed: malformed patch — unexpected line "```" inside hunk @@ -3,1 +3,1 @@',
      },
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
      {
        error:
          'patch-malformed: malformed patch — unexpected line "1.5" inside hunk @@ -1,2 +1,1 @@',
      },
    ],
  ])('%s', async (_name, tree, patch, expected) => {
    expect(await apply(patch, tree)).toEqual(expected);
  });
});
