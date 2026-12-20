import { NotImplementedError } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import * as main from '../fixtures/main-apply-patch-004c01d4a.ts';
import { ProjectToolError } from './files.ts';
import { patchLineRoles, planUnifiedPatch } from './patch.ts';

// No hunk lost or misapplied (ADR-0582 §3, bodies recounted since #683): readable rows next to the
// generated differential. P2 rows: patches main applied as they plainly ask — still applied,
// byte-identical. Class rows: main's result, then this engine's.
const tree: Record<string, string> = {
  'x.txt': 'a\nb\nc\nd\ne\nf\n',
  'y.txt': 'p\n',
  's.txt': 'a\nb\na\n',
  'm.txt': 'a\n- \nb\n',
  'c.txt': 'a\r\nb\r\n',
  'b.txt': 'a\nb\n\nc\n',
  'old.txt': 'a\nb\n',
  'm.sh': 'p\n',
};
type Result = { changes: unknown[] } | { error: string };

function result(plan: typeof planUnifiedPatch | typeof main.planUnifiedPatch, patch: string) {
  try {
    return { changes: plan(patch, (path) => tree[path] ?? null) };
  } catch (error) {
    if (error instanceof ProjectToolError) return { error: `${error.code}: ${error.message}` };
    return { error: `${(error as Error).name}: ${(error as Error).message}` };
  }
}
const write = (path: string, content: string) => ({
  changes: [{ path, action: 'write', content }],
});
const edit = '--- a/s.txt\n+++ b/s.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n a\n';
const sB = write('s.txt', 'a\nB\na\n');
const yP = '--- a/y.txt\n+++ b/y.txt\n@@ -1 +1 @@\n-p\n+P\n';
const yPWritten = write('y.txt', 'P\n');
const both = { changes: [...sB.changes, ...yPWritten.changes] };
const two = (between: string) =>
  `--- a/x.txt\n+++ b/x.txt\n@@ -1,2 +1,2 @@\n-a\n+A\n b\n${between}@@ -5,2 +5,2 @@\n-e\n+E\n f\n`;
const xFirst = write('x.txt', 'A\nb\nc\nd\ne\nf\n');
const fp = (subject: string, body: string) =>
  `From 1 Mon Sep 17 00:00:00 2001\nFrom: A <a@b>\nSubject: [PATCH] ${subject}\n\n---\n x | 0\n\n${body}-- \n2.50.1 (Apple Git-155)\n\n`;
const malformed = (message: string) => ({ error: `patch-malformed: malformed patch — ${message}` });
const notImplemented = (feature: string) => ({
  error: `NotImplementedError: Not implemented: agent.apply_patch.${feature}`,
});
const noFileDiffs = {
  error: 'Error: apply_patch: no file diffs found — expected a standard unified diff',
};
const unexpected = (line: string, hunk: string) =>
  malformed(`unexpected line "${line}" inside hunk ${hunk}`);
const mismatch = (hunk: string, path: string) => ({
  error: `patch-hunk-mismatch: hunk ${hunk} does not match the current content of ${path}`,
});
const sHunk = '@@ -1,3 +1,3 @@';
const countedTo = (line: string) =>
  malformed(
    `hunk @@ -1 +1 @@ counts its lines up to the blank line before "${line}": the lines after it may be no part of it`,
  );
const orphan = (hunk: string) =>
  malformed(
    `hunk "${hunk}" has no file header (--- / +++) right before it; the hunks of one file follow one another directly`,
  );

describe('P2: what main applied as asked still applies, the same', () => {
  it.each<[string, string, Result]>([
    [
      'the final newline as the last hunk’s missing (empty) context line',
      '--- a/b.txt\n+++ b/b.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n',
      write('b.txt', 'a\nB\n\nc\n'),
    ],
    ['an over-count by one at EOF', '--- a/s.txt\n+++ b/s.txt\n@@ -2,3 +2,3 @@\n-b\n+B\n a\n', sB],
    // B2: uncounted lines that are no edit.
    [
      'one context line over the count',
      '--- a/x.txt\n+++ b/x.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n c\n',
      write('x.txt', 'a\nB\nc\nd\ne\nf\n'),
    ],
    [
      'a duplicate no-newline marker (N3)',
      `${yP}\\ No newline at end of file\n\\ No newline at end of file\n`,
      write('y.txt', 'P'),
    ],
    ['a markdown heading before the patch', `## Fix\n\n${edit}`, sB],
    [
      'notes after the closing fence, bullets and rules included',
      `\`\`\`diff\n${edit}\`\`\`\n\nChanges:\n- replaced b with B\n---\n    indented\n`,
      sB,
    ],
    [
      'prose starting with diff before the patch (F3a)',
      `diff for the fix:\n\`\`\`diff\n${edit}\`\`\`\n`,
      sB,
    ],
    [
      'prose starting with diff -… that is no diff command',
      `diff -u is what I used\nHere:\n${edit}`,
      sB,
    ],
    [
      'a blank line and a fence after diff --git (F3b)',
      `\`\`\`diff\ndiff --git a/s.txt b/s.txt\n\n${edit}\`\`\`\n`,
      sB,
    ],
    [
      'a prose line inside a git header ends it (N4)',
      `diff --git a/s.txt b/s.txt\n# note\n${edit}`,
      sB,
    ],
    [
      'a format-patch signature',
      `From 1 Mon Sep 17 00:00:00 2001\nSubject: [PATCH] s\n---\n s.txt | 2 +-\n\ndiff --git a/s.txt b/s.txt\nindex 1..2 100644\n${edit}-- \n2.50.0\n\n`,
      sB,
    ],
    [
      'a CRLF format-patch signature on a CRLF file (F2c)',
      '--- a/c.txt\r\n+++ b/c.txt\r\n@@ -1,2 +1,2 @@\r\n-a\r\n+A\r\n b\r\n-- \r\n2.50.0\r\n',
      write('c.txt', 'A\r\nb\r\n'),
    ],
    ['a signature with its space trimmed', `${edit}--\n2.50.0\n`, sB],
    [
      'a format-patch series: the next mail’s diffstat after the signature',
      `${edit}-- \n2.39.3 (Apple Git-146)\n\nFrom 2 Mon Sep 17 00:00:00 2001\nSubject: [PATCH 2/2] y\n---\n y.txt | 2 +-\n 1 file changed\n\n${yP}`,
      both,
    ],
    [
      'hg export: a diff -r line, then the file diff',
      `# HG changeset patch\n# User A\n\nmsg\n\ndiff -r 111 -r 222 s.txt\n${edit}`,
      sB,
    ],
    ['a GNU diff -u line before its file diff', `diff -u a/s.txt b/s.txt\n${edit}`, sB],
    [
      'an empty hunk inside an edit (F2a)',
      '--- a/s.txt\n+++ b/s.txt\n@@ -2 +2 @@\n-b\n+B\n@@ -3,0 +3,0 @@\n',
      sB,
    ],
    [
      'a git rename whose headers agree with ---/+++',
      'diff --git a/y.txt b/n.txt\nsimilarity index 50%\nrename from y.txt\nrename to n.txt\n--- a/y.txt\n+++ b/n.txt\n@@ -1 +1 @@\n-p\n+P\n',
      { changes: [...write('n.txt', 'P\n').changes, { path: 'y.txt', action: 'delete' }] },
    ],
  ])('%s', (_name, patch, expected) => {
    expect(result(main.planUnifiedPatch, patch)).toEqual(expected);
    expect(result(planUnifiedPatch, patch)).toEqual(expected);
  });
});

describe('no hunk lost or misapplied, no miscounted edit dropped', () => {
  it.each<[string, string, Result, Result]>([
    // Rule 1: every @@ line is a hunk of a file whose header was read, or the patch rejects.
    // A blank line between hunks: main dropped the next hunk, and nothing says whose it is (A) —
    // unless the counts take it as empty context (#683, review round 2).
    ['L1 blank line between hunks', two('\n'), xFirst, orphan('@@ -5,2 +5,2 @@')],
    ['L2 prose line between hunks', two('and then\n'), xFirst, orphan('@@ -5,2 +5,2 @@')],
    [
      'context over the count, then the next hunk',
      two(' c\n'),
      xFirst,
      write('x.txt', 'A\nb\nc\nd\nE\nf\n'),
    ],
    [
      'L4 invalid @@ line',
      two('@@ invalid @@\n'),
      xFirst,
      malformed('invalid hunk header "@@ invalid @@"'),
    ],
    [
      'L5 diff line between hunks',
      two('diff --git a/x.txt b/x.txt\n'),
      xFirst,
      orphan('@@ -5,2 +5,2 @@'),
    ],
    [
      'a hunk before any file header',
      `@@ -1 +1 @@\n-z\n+Z\n${yP}`,
      yPWritten,
      orphan('@@ -1 +1 @@'),
    ],
    [
      'B1 prose and a mangled header between files: never into the previous file',
      `${yP}Now x.txt:\n---a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n-a\n+A\n`,
      yPWritten,
      unexpected('Now x.txt:', '@@ -1 +1 @@'),
    ],
    [
      'B1 a header-less second fence',
      `\`\`\`diff\n${yP}\`\`\`\nIn x.txt:\n\`\`\`diff\n@@ -1,0 +1,1 @@\n+import z\n\`\`\`\n`,
      yPWritten,
      orphan('@@ -1,0 +1,1 @@'),
    ],
    // Rule 2 (#683): a body is recounted up to a terminator; a line ending it that is none rejects.
    [
      'L3 header counts smaller than the body',
      '--- a/x.txt\n+++ b/x.txt\n@@ -2,1 +2,1 @@\n b\n-c\n+C\n d\n',
      write('x.txt', 'a\nb\nc\nd\ne\nf\n'),
      write('x.txt', 'a\nb\nC\nd\ne\nf\n'),
    ],
    [
      'F5 a bare `-- ` right after a hunk: a deletion of `- `',
      '--- a/m.txt\n+++ b/m.txt\n@@ -1 +1 @@\n-a\n+A\n-- \n',
      write('m.txt', 'A\n- \nb\n'),
      write('m.txt', 'A\nb\n'),
    ],
    [
      'a bare `-- ` then a line that is no git version (N2): a deletion, prose after it',
      '--- a/m.txt\n+++ b/m.txt\n@@ -1 +1 @@\n-a\n+A\n-- \n1 more thing\n',
      write('m.txt', 'A\n- \nb\n'),
      write('m.txt', 'A\nb\n'),
    ],
    // Lines that read as body are body: a deletion or context must match the file.
    ['a bullet right after the hunk', `${yP}- done\n`, yPWritten, mismatch('@@ -1 +1 @@', 'y.txt')],
    // Counts that end a body at an empty line, an edit after it: the rest may be prose (#683).
    ['a bullet after a blank line', `${yP}\n- done\n`, yPWritten, countedTo('- done')],
    ['a rule after a blank line', `${yP}\n---\n`, yPWritten, mismatch('@@ -1 +1 @@', 'y.txt')],
    [
      'an indented note after a blank line, then a bullet',
      `${yP}\n    note\n- done\n`,
      yPWritten,
      mismatch('@@ -1 +1 @@', 'y.txt'),
    ],
    [
      'C an edit after uncounted context and a blank line',
      `${yP} q\n\n+Q\n`,
      yPWritten,
      mismatch('@@ -1 +1 @@', 'y.txt'),
    ],
    ['a rule right after the hunk', `${yP}---\n`, yPWritten, mismatch('@@ -1 +1 @@', 'y.txt')],
    [
      'an addition after uncounted context',
      `${yP} q\n+Q\n`,
      yPWritten,
      mismatch('@@ -1 +1 @@', 'y.txt'),
    ],
    // Main applied these as asked; a line ending a body that is no terminator could be a body line
    // that lost its prefix, the rest of the hunk behind it (P1 over P2).
    ['an indented note right after the hunk', `${edit}    note\n`, sB, mismatch(sHunk, 's.txt')],
    ['an indented note after a blank line', `${edit}\n    note\n`, sB, mismatch(sHunk, 's.txt')],
    // A line starting with a space is context, as in git: never a separator (critic, #683).
    ['a whitespace-only line right after the hunk', `${edit}  \n`, sB, mismatch(sHunk, 's.txt')],
    [
      'a sentence after a blank line',
      `${edit}\nThat fixes it.\n- done\n`,
      sB,
      unexpected('That fixes it.', sHunk),
    ],
    [
      'a tab-only line after the hunk, then a bullet',
      `${edit}\t\n- done\n`,
      sB,
      unexpected('\t', sHunk),
    ],
    [
      'a markdown heading and bullets after the hunk',
      `${edit}## Notes\n- done\n`,
      sB,
      unexpected('## Notes', sHunk),
    ],
    [
      'prose starting with diff after the patch (F3c)',
      `${edit}diff applies cleanly.\nDone.\n`,
      sB,
      sB,
    ],
    [
      'an unsigned format-patch series',
      `${edit}From 2 Mon Sep 17 00:00:00 2001\nSubject: [PATCH 2/2] y\n---\n y.txt | 2 +-\n\n${yP}`,
      both,
      both,
    ],
    [
      'git log -p of two commits',
      `commit 1111\nAuthor: A <a@b>\n\n    first\n\ndiff --git a/s.txt b/s.txt\n${edit}\ncommit 2222\nAuthor: A <a@b>\n\n    second\n    - bullet\n\ndiff --git a/y.txt b/y.txt\n${yP}`,
      both,
      both,
    ],
    // Rule 3: a git header admits what the engine implements.
    [
      'L6 edit-like line in a git header',
      'diff --git a/x.txt b/x.txt\n+LOST\n--- a/x.txt\n+++ b/x.txt\n@@ -2 +2 @@\n-b\n+B\n',
      write('x.txt', 'a\nB\nc\nd\ne\nf\n'),
      malformed('"+LOST" is not a git header line'),
    ],
    [
      'L7 deleted file mode over a modification',
      'diff --git a/x.txt b/x.txt\ndeleted file mode 100644\n--- a/x.txt\n+++ b/x.txt\n@@ -2 +2 @@\n-b\n+B\n',
      write('x.txt', 'a\nB\nc\nd\ne\nf\n'),
      malformed('"--- a/x.txt" contradicts "deleted file mode 100644"'),
    ],
    [
      'rename headers that disagree with ---/+++',
      `diff --git a/y.txt b/n.txt\nrename from y.txt\nrename to n.txt\n${yP}`,
      yPWritten,
      malformed('"--- a/y.txt" contradicts "rename to n.txt"'),
    ],
    [
      'a deleted-file header with a prose line, then a pair that contradicts it',
      `diff --git a/y.txt b/y.txt\ndeleted file mode 100644\n# note\n${yP}`,
      yPWritten,
      malformed('"--- a/y.txt" contradicts "deleted file mode 100644"'),
    ],
    [
      'a rename header that reaches a hunk with no ---/+++',
      'diff --git a/x.txt b/n.txt\nrename from x.txt\nrename to n.txt\n@@ -1 +1 @@\n-a\n+A\n',
      noFileDiffs,
      notImplemented('rename'),
    ],
    [
      'L8 pure rename alone',
      'diff --git a/x.txt b/n.txt\nsimilarity index 100%\nrename from x.txt\nrename to n.txt\n',
      noFileDiffs,
      notImplemented('rename'),
    ],
    [
      'L18 pure rename beside another file diff',
      `diff --git a/x.txt b/n.txt\nsimilarity index 100%\nrename from x.txt\nrename to n.txt\ndiff --git a/y.txt b/y.txt\n${yP}`,
      yPWritten,
      notImplemented('rename'),
    ],
    [
      'L19 empty new file beside another file diff',
      `diff --git a/e.txt b/e.txt\nnew file mode 100644\nindex 0000000..e69de29\ndiff --git a/y.txt b/y.txt\n${yP}`,
      yPWritten,
      notImplemented('empty-file'),
    ],
    [
      'L20 mode change beside another file diff',
      `diff --git a/x.txt b/x.txt\nold mode 100644\nnew mode 100755\ndiff --git a/y.txt b/y.txt\n${yP}`,
      yPWritten,
      notImplemented('mode'),
    ],
    [
      'L21 pure copy beside another file diff',
      `diff --git a/x.txt b/n.txt\nsimilarity index 100%\ncopy from x.txt\ncopy to n.txt\ndiff --git a/y.txt b/y.txt\n${yP}`,
      yPWritten,
      notImplemented('copy'),
    ],
    [
      'S2 real format-patch of git mv (git 2.50.1)',
      fp(
        'mv',
        'diff --git a/old.txt b/new.txt\nsimilarity index 100%\nrename from old.txt\nrename to new.txt\n',
      ),
      noFileDiffs,
      notImplemented('rename'),
    ],
    [
      'real format-patch of a mode change (git 2.50.1)',
      fp('mode', 'diff --git a/m.sh b/m.sh\nold mode 100644\nnew mode 100755\n'),
      noFileDiffs,
      notImplemented('mode'),
    ],
    [
      'real format-patch of an empty file (git 2.50.1)',
      fp('empty', 'diff --git a/e.txt b/e.txt\nnew file mode 100644\nindex 0000000..e69de29\n'),
      noFileDiffs,
      notImplemented('empty-file'),
    ],
    [
      'S2 a fenced rename followed by a sentence',
      '```diff\ndiff --git a/old.txt b/new.txt\nrename from old.txt\nrename to new.txt\n```\nThat renames it.\n',
      noFileDiffs,
      notImplemented('rename'),
    ],
  ])('%s', (_name, patch, before, now) => {
    expect(result(main.planUnifiedPatch, patch)).toEqual(before);
    expect(result(planUnifiedPatch, patch)).toEqual(now);
  });

  // Known limitation (rule 4): after a closing fence, edit-like text is prose. Right after a body
  // a prose line rejects (#683).
  it('an edit after a closing fence, with no @@ before it, is prose — as on main', () => {
    const fenced = `\`\`\`diff\n${edit}\`\`\`\n-a\n+A\n`;
    expect(result(planUnifiedPatch, fenced)).toEqual(sB);
    expect(result(main.planUnifiedPatch, fenced)).toEqual(sB);
    const unfenced = `${edit}...\n-a\n+A\n`;
    expect(result(main.planUnifiedPatch, unfenced)).toEqual(sB);
    expect(result(planUnifiedPatch, unfenced)).toEqual(unexpected('...', sHunk));
  });

  it('gives every line one role', () => {
    expect(patchLineRoles(`Fix:\ndiff --git a/s.txt b/s.txt\n\n${edit} c\n-- \n2.50.0\n`)).toEqual([
      'prose',
      'header',
      'prose',
      'file-header',
      'file-header',
      'hunk-header',
      'body',
      'body',
      'body',
      'body',
      'body',
      'signature',
      'signature',
      'prose',
    ]);
    // Prose right after a body: prose if no edit follows it, else it could be a mangled body line.
    expect(patchLineRoles(`${edit}Done.\n`).at(-2)).toBe('prose');
    expect(() => patchLineRoles(`${edit}Done.\n-a\n`)).toThrow(ProjectToolError);
    // The run's trailing separators part it from what follows: prose.
    expect(patchLineRoles(`\`\`\`diff\n${edit}\n\t\n\`\`\`\n`).slice(-5)).toEqual([
      'body',
      'prose',
      'prose',
      'prose',
      'prose',
    ]);
    expect(patchLineRoles(`diff --git a/s.txt b/s.txt\nindex 1..2 100644\n${edit}`)[1]).toBe(
      'header',
    );
    expect(() => patchLineRoles('diff --git a/x b/x\nold mode 100644\nnew mode 100755\n')).toThrow(
      NotImplementedError,
    );
  });
});

// Outside review of #527, round 2 (A, B, C, mutants R1e, R2k).
describe('review round 2', () => {
  const files2: Record<string, string> = {
    'x.ts': 'export const a = 1;\n',
    'o.txt': 'a\n',
    'w.txt': 'a\nb\nc\nd\n',
  };
  function outcome(plan: typeof planUnifiedPatch | typeof main.planUnifiedPatch, patch: string) {
    try {
      return { changes: plan(patch, (path) => files2[path] ?? null) };
    } catch (error) {
      if (error instanceof ProjectToolError) return { error: error.code };
      return { error: `${(error as Error).name}: ${(error as Error).message}` };
    }
  }
  const xA = '--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-export const a = 1;\n+export const a = 2;\n';
  it.each<[string, string, unknown]>([
    [
      'A a dropped header, a blank line in its place',
      `${xA}\n@@ -0,0 +1,2 @@\n+export const y = 1;\n+export default y;\n`,
      { error: 'patch-malformed' },
    ],
    [
      'B prose inside a git rename header that has its pair',
      'diff --git a/o.txt b/r.txt\nsimilarity index 50%\nrename from o.txt\nrename to r.txt\nRenamed and edited:\n--- a/o.txt\n+++ b/r.txt\n@@ -1 +1 @@\n-a\n+A\n',
      {
        changes: [
          { path: 'r.txt', action: 'write', content: 'A\n' },
          { path: 'o.txt', action: 'delete' },
        ],
      },
    ],
    [
      'B prose inside a new-file header that has its pair',
      'diff --git a/n.txt b/n.txt\nnew file mode 100644\nThe new file:\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1 @@\n+n\n',
      { changes: [{ path: 'n.txt', action: 'write', content: 'n\n' }] },
    ],
    // #683: the recounted body (its blank line empty context) must match the file.
    [
      'C undercount, a blank line, an edit',
      '--- a/w.txt\n+++ b/w.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n\n-d\n+D\n',
      { error: 'patch-malformed' },
    ],
    [
      'C uncounted context, a blank line, an addition',
      '--- a/w.txt\n+++ b/w.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n c\n\n+X\n',
      { error: 'patch-hunk-mismatch' },
    ],
    // #683: both markers are body; a new-side marker on a hunk that does not end the file strips
    // its final newline — known limitation L12 (slice 4), as one marker did on main.
    [
      'R1e a second marker between hunks',
      '--- a/w.txt\n+++ b/w.txt\n@@ -1 +1 @@\n-a\n+A\n\\ No newline at end of file\n\\ No newline at end of file\n@@ -4 +4 @@\n-d\n+D\n',
      { changes: [{ path: 'w.txt', action: 'write', content: 'A\nb\nc\nD' }] },
    ],
    [
      'R2k a rule then a version-looking line is no signature',
      `${xA}---\n2.50.0\n`,
      { error: 'patch-hunk-mismatch' },
    ],
  ])('%s', (_name, patch, expected) => {
    expect(outcome(planUnifiedPatch, patch)).toEqual(expected);
  });
});

// Outside review of #527, round 3 (D, S-2, N-a).
describe('review round 3', () => {
  const files3: Record<string, string> = {
    x: 'a\nb\n\nc\nd\ne\n',
    'o.txt': 'a\n',
  };
  function outcome(patch: string) {
    try {
      return { changes: planUnifiedPatch(patch, (path) => files3[path] ?? null) };
    } catch (error) {
      if (error instanceof ProjectToolError) return { error: error.code };
      return { error: `${(error as Error).name}: ${(error as Error).message}` };
    }
  }
  const head = '--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n';
  const mismatched = { error: 'patch-hunk-mismatch' };
  // #683: an edit behind blank and context lines is in the recounted body: applied where the whole
  // body matches the file, rejected where it does not — never dropped. Counts that end the body at
  // the blank line, an edit right after it, say the rest may be prose: rejected (review round 1;
  // a context line after it continues the hunk: round 3).
  const counted = { error: 'patch-malformed' };
  const recounted = '--- a/x\n+++ b/x\n@@ -1,4 +1,4 @@\n a\n-b\n+B\n';
  it.each<[string, string, unknown]>([
    [
      'D blank, context, edit',
      `${head}\n c\n-d\n+D\n`,
      { changes: [{ path: 'x', action: 'write', content: 'a\nB\n\nc\nD\ne\n' }] },
    ],
    [
      'D blank, context, edit, counts past the blank',
      `${recounted}\n c\n-d\n+D\n`,
      {
        changes: [{ path: 'x', action: 'write', content: 'a\nB\n\nc\nD\ne\n' }],
      },
    ],
    ['D context, blank, context, edit', `${head} \n\n c\n-d\n+D\n`, mismatched],
    ['D blank, blank, context, edit', `${head}\n\n c\n-d\n+D\n`, mismatched],
    [
      'D blank, context, context, addition',
      `${head}\n c\n d\n+X\n`,
      { changes: [{ path: 'x', action: 'write', content: 'a\nB\n\nc\nd\nX\ne\n' }] },
    ],
    [
      'D blank, context, context, addition, counts past the blank',
      `${recounted}\n c\n d\n+X\n`,
      {
        changes: [{ path: 'x', action: 'write', content: 'a\nB\n\nc\nd\nX\ne\n' }],
      },
    ],
    ['D blank, marker, edit', `${head}\n\\ No newline at end of file\n-d\n`, mismatched],
    ['N-a blank, blank, edit', `${head}\n\n-d\n`, counted],
    ['N-a blank, blank, hunk', `${head}\n\n@@ -5 +5 @@\n-d\n+D\n`, { error: 'patch-malformed' }],
    [
      'N-a a blank the counts take, hunk',
      '--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n\n@@ -5 +5 @@\n-d\n+D\n',
      { changes: [{ path: 'x', action: 'write', content: 'a\nB\n\nc\nD\ne\n' }] },
    ],
    ['N-a blank, pure insertion', `${head}\n@@ -5,0 +6 @@\n+D\n`, { error: 'patch-malformed' }],
    [
      'S-2 git log -p: a pure-rename commit, then another commit',
      'commit 1111\nAuthor: A <a@b>\nDate:   Mon\n\n    rename\n\ndiff --git a/o.txt b/r.txt\nsimilarity index 100%\nrename from o.txt\nrename to r.txt\n\ncommit 2222\nAuthor: A <a@b>\nDate:   Mon\n\n    edit x\n\ndiff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n',
      { error: 'NotImplementedError: Not implemented: agent.apply_patch.rename' },
    ],
    [
      'S-2 commit lines right after the header, then a blank line',
      'diff --git a/o.txt b/r.txt\nsimilarity index 100%\nrename from o.txt\nrename to r.txt\ncommit 2222\nAuthor: A <a@b>\nDate:   Mon\n\n    edit x\n\ndiff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n',
      { error: 'NotImplementedError: Not implemented: agent.apply_patch.rename' },
    ],
    [
      'S-2 real git log -p of three header-only commits (git 2.50.1)',
      'commit fbabe1d35af2c9e3ae734209dce7c5aa6ff95b53\nAuthor: A <a@b>\nDate:   Fri Dec 4 15:45:18 2026 +0100\n\n    empty\n\ndiff --git a/e.txt b/e.txt\nnew file mode 100644\nindex 0000000..e69de29\n\ncommit c7740c56a562a60eddf525de39111bc772d4617f\nAuthor: A <a@b>\nDate:   Fri Dec 4 15:45:18 2026 +0100\n\n    mode\n\ndiff --git a/m.sh b/m.sh\nold mode 100644\nnew mode 100755\n\ncommit 122bafb28ee9abfaeb10e9906d496ff35cfccc00\nAuthor: A <a@b>\nDate:   Fri Dec 4 15:45:18 2026 +0100\n\n    mv\n\ndiff --git a/old.txt b/new.txt\nsimilarity index 100%\nrename from old.txt\nrename to new.txt\n',
      { error: 'NotImplementedError: Not implemented: agent.apply_patch.empty-file' },
    ],
  ])('%s', (_name, patch, expected) => {
    expect(outcome(patch)).toEqual(expected);
  });
});

// Outside review of #527, round 4 (B1): a blank line before a git header's pair keeps the header.
describe('review round 4', () => {
  const files4: Record<string, string> = { o: 'a\n', d: 'a\n' };
  const outcome = (plan: typeof planUnifiedPatch | typeof main.planUnifiedPatch, patch: string) => {
    try {
      return { changes: plan(patch, (path) => files4[path] ?? null) };
    } catch (error) {
      return { error: `${(error as Error).name}: ${(error as Error).message}` };
    }
  };
  it.each<[string, string, unknown]>([
    [
      'B1 a rename, a blank line, its pair',
      'diff --git a/o b/r\nsimilarity index 50%\nrename from o\nrename to r\n\n--- a/o\n+++ b/r\n@@ -1 +1 @@\n-a\n+A\n',
      {
        changes: [
          { path: 'r', action: 'write', content: 'A\n' },
          { path: 'o', action: 'delete' },
        ],
      },
    ],
    [
      'B1 a new file with content, a blank line, its pair',
      'diff --git a/n b/n\nnew file mode 100644\nindex 0000000..1111111\n\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+n\n',
      { changes: [{ path: 'n', action: 'write', content: 'n\n' }] },
    ],
    [
      'B1 a deleted file, two blank lines, its pair',
      'diff --git a/d b/d\ndeleted file mode 100644\n\n\n--- a/d\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n',
      { changes: [{ path: 'd', action: 'delete' }] },
    ],
  ])('%s', (_name, patch, expected) => {
    expect(outcome(main.planUnifiedPatch, patch)).toEqual(expected);
    expect(outcome(planUnifiedPatch, patch)).toEqual(expected);
  });

  it("a --- with no +++ in a git header is no pair: main's error", () => {
    const patch = 'diff --git a/o b/r\nrename from o\nrename to r\n\n--- a/o\nnope\n';
    expect(outcome(planUnifiedPatch, patch)).toEqual({
      error: 'ProjectToolError: malformed patch — "--- a/o" is not followed by a +++ line',
    });
  });
});

// Outside review of #527, round 5 (B1'): header-only is decided by the next pair, not by what
// ends the header's own lines.
describe('review round 5', () => {
  const files5: Record<string, string> = { o: 'a\n' };
  const outcome = (plan: typeof planUnifiedPatch | typeof main.planUnifiedPatch, patch: string) => {
    try {
      return { changes: plan(patch, (path) => files5[path] ?? null) };
    } catch (error) {
      return { error: `${(error as Error).name}: ${(error as Error).message}` };
    }
  };
  const rename = 'diff --git a/o b/r\nsimilarity index 50%\nrename from o\nrename to r\n';
  const pair = '--- a/o\n+++ b/r\n@@ -1 +1 @@\n-a\n+A\n';
  const renamed = {
    changes: [
      { path: 'r', action: 'write', content: 'A\n' },
      { path: 'o', action: 'delete' },
    ],
  };
  it.each<[string, string, unknown]>([
    ['B1′ blank, prose, pair', `${rename}\nRenamed and edited:\n${pair}`, renamed],
    ['B1′ blank, fence, pair', `${rename}\n\`\`\`\n${pair}`, renamed],
    ['B1′ blank, whitespace-only line, pair (n6)', `${rename}\n   \n${pair}`, renamed],
    ['B1′ a signature before the pair', `${rename}-- \n2.50.0\n\n${pair}`, renamed],
    ['B1′ a diff -u line before the pair', `${rename}diff -u o r\n${pair}`, renamed],
    [
      'B1′ new file mode, blank, index, pair',
      'diff --git a/n b/n\nnew file mode 100644\n\nindex 0000000..1111111\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+n\n',
      { changes: [{ path: 'n', action: 'write', content: 'n\n' }] },
    ],
  ])('%s', (_name, patch, expected) => {
    expect(outcome(main.planUnifiedPatch, patch)).toEqual(expected);
    expect(outcome(planUnifiedPatch, patch)).toEqual(expected);
  });

  it.each<[string, string, unknown]>([
    // Round 6: a header line anywhere in the zone is the header's; here it contradicts the pair.
    [
      'a rename line after a blank line in a git header contradicts the pair',
      'diff --git a/o b/o\n\nrename to q\n--- a/o\n+++ b/o\n@@ -1 +1 @@\n-a\n+A\n',
      { error: 'ProjectToolError: malformed patch — "--- a/o" contradicts "rename to q"' },
    ],
    // A second diff --git before the pair: git itself reads the first header as header-only.
    [
      'a second diff --git before the pair',
      `${rename}\ndiff --git a/o b/r\n${pair}`,
      { error: 'NotImplementedError: Not implemented: agent.apply_patch.rename' },
    ],
    // Between the header and its pair an edit-like line still rejects.
    [
      'an indented line between the header and its pair',
      `${rename}\n    note\n${pair}`,
      { error: 'ProjectToolError: malformed patch — "    note" is not a git header line' },
    ],
  ])('%s', (_name, patch, expected) => {
    expect(outcome(planUnifiedPatch, patch)).toEqual(expected);
  });
});

// Outside review of #527, round 6 (B-C, S-1, S-2): one zone from `diff --git` to the next pair,
// git diff header, `@@` or the end; every header line in it is the header's.
describe('review round 6', () => {
  const files6: Record<string, string> = { a: 'a\n', o: 'a\n', x: 'x\n' };
  const outcome = (patch: string) => {
    try {
      return { changes: planUnifiedPatch(patch, (path) => files6[path] ?? null) };
    } catch (error) {
      return { error: `${(error as Error).name}: ${(error as Error).message}` };
    }
  };
  const copy = { error: 'NotImplementedError: Not implemented: agent.apply_patch.copy' };
  const rename = { error: 'NotImplementedError: Not implemented: agent.apply_patch.rename' };
  const body = '--- a/a\n+++ b/b\n@@ -1 +1 @@\n-a\n+A\n';
  it.each<[string, string, unknown]>([
    [
      'B-C a blank line before copy lines',
      `diff --git a/a b/b\nsimilarity index 50%\n\ncopy from a\ncopy to b\n${body}`,
      copy,
    ],
    [
      'B-C a prose line before copy lines',
      `diff --git a/a b/b\nsimilarity index 50%\nCopied:\ncopy from a\ncopy to b\n${body}`,
      copy,
    ],
    [
      'S-2 rename lines after a prose line, no pair',
      '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-x\n+X\ndiff --git a/o b/r\nsimilarity index 100%\nRenamed:\nrename from o\nrename to r\n',
      rename,
    ],
    // S-b: `git show -c` prints `diff --combined`, which ends the zone as `diff --cc` does.
    [
      'S-1 real git show -c of a rename and a merge (git 2.50.1)',
      'commit 6e4a9e20f93d6a3307b394286c04382f3bf5fc73\nAuthor: A <a@b>\nDate:   Fri Dec 4 19:05:05 2026 +0100\n\n    rename\n\ndiff --git a/o b/r\nsimilarity index 100%\nrename from o\nrename to r\n\ncommit f8a4113cd6d8ba5cf968eed0da5f318e4e252955\nMerge: 0fed3a4 4f448e2\nAuthor: A <a@b>\nDate:   Fri Dec 4 19:05:05 2026 +0100\n\n    Merge side into main\n\ndiff --combined x\nindex d735d34,62d8fe9..eb4d952\n--- a/x\n+++ b/x\n@@@ -1,1 -1,1 +1,1 @@@\n- x2\n -X\n++X2\n',
      rename,
    ],
    [
      'S-1 real git show of a rename and a merge (git 2.50.1)',
      'commit 6e4a9e20f93d6a3307b394286c04382f3bf5fc73\nAuthor: A <a@b>\nDate:   Fri Dec 4 19:05:05 2026 +0100\n\n    rename\n\ndiff --git a/o b/r\nsimilarity index 100%\nrename from o\nrename to r\n\ncommit f8a4113cd6d8ba5cf968eed0da5f318e4e252955\nMerge: 0fed3a4 4f448e2\nAuthor: A <a@b>\nDate:   Fri Dec 4 19:05:05 2026 +0100\n\n    Merge side into main\n\ndiff --cc x\nindex d735d34,62d8fe9..eb4d952\n--- a/x\n+++ b/x\n@@@ -1,1 -1,1 +1,1 @@@\n- x2\n -X\n++X2\n',
      rename,
    ],
  ])('%s', (_name, patch, expected) => {
    expect(outcome(patch)).toEqual(expected);
  });
});

// Review of #527, round 7 (B7): of duplicate `rename from` / `rename to` lines the last counts, as in
// git; it is the one checked against the pair.
describe('review round 7', () => {
  const outcome = (patch: string) => {
    try {
      return { changes: planUnifiedPatch(patch, (path) => (path === 'a' ? 'a\n' : null)) };
    } catch (error) {
      return { error: `${(error as Error).name}: ${(error as Error).message}` };
    }
  };
  const pair = '--- a/a\n+++ b/b\n@@ -1 +1 @@\n-a\n+A\n';
  it('the last rename from agrees with the pair: applied, as the baseline and git apply do', () => {
    expect(
      outcome(`diff --git a/a b/b\nrename from wrong\nrename from a\nrename to b\n${pair}`),
    ).toEqual({
      changes: [
        { path: 'b', action: 'write', content: 'A\n' },
        { path: 'a', action: 'delete' },
      ],
    });
  });
  it('the last rename from contradicts the pair: rejected', () => {
    expect(
      outcome(`diff --git a/a b/b\nrename from a\nrename from wrong\nrename to b\n${pair}`),
    ).toEqual({
      error: 'ProjectToolError: malformed patch — "--- a/a" contradicts "rename from wrong"',
    });
  });
});
