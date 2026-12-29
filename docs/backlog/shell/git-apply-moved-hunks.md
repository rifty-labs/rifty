---
area: shell
status: draft
title: Git apply finds a hunk whose lines moved
created: 2026-12-29
why: A patch made for a file that has since got a line above it applies in git; rifty refuses it by name (`git.apply.offset`).
user_story: As a user of an AI agent I want its patch applied where its line numbers are a little off, but today the whole patch is refused
sources: [PR #1853 review, git 2.53.0 and 2.56.1 on Linux]
code: [packages/shell/src/commands/_git-patch.ts]
---

## Context

Measured without settings `apply.*`, both versions the same; `applyHunks` has the rule of the places, all but the choice.

- git takes the lines of a hunk (context and `-`) where they stand whole. No line may differ.
- Any distance, up and down: a hunk of line 4900 went to line 50. `apply -v` says `Hunk #1 succeeded at 50 (offset -4850 lines).`
- Of several places the nearest to the number: 5–7 stood at 5, 25, 45, `@@ -28,3 +28,3 @@` took 25.
- A hunk that begins at line 0 or 1 stands only at the beginning, one with no context below only at the end of the file:
  `@@ -5,0 +6 @@` of `diff -U0` lands at the end.
- `apply.ignoreWhitespace=change`: a line ` a c` stands on `a  c` too.
- 1797 combinations of a file of 0–6 lines, context above and below, numbers off by up to 2: no exception to these.

A file that is not there, `--- a/y`, `+++ b/y`, `@@ -0,0 +1 @@` with no `diff --git` line: git writes `y`, rifty says `y: No such file or directory`.

`applyHunks` copies the file for each hunk: 200,000 lines and 5,000 hunks take 9 s, git under 1 s.

## Acceptance

- [ ] The rows of `git-ls-files.integration.test.ts` that expect `git.apply.offset` expect what git writes.
- [ ] Two equal places, one hunk after another that moved, a place between two hunks: beside the host's git, by bytes.
