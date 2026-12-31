---
area: shell
status: draft
title: shell git apply makes the new file of a diff -u whatever its time
created: 2026-12-31
why: a `diff -u` that names a new file on both sides applies only with the time 0 and LF; git goes by `@@ -0,0`
sources: [git 2.53.0 on Linux, docs/public/compat/git.md]
code: [packages/shell/src/commands/_git-patch.ts]
---

## Context

Found by the review of A21; the same on main before it. `isNoTime` tells a file that is not there by the time
0 (`diff -N`), up to the end of the line without a CR. git makes the file where the hunk has no old lines.
Probe (no file `n`; `--- a/n<TAB><time>`, `+++ b/n<TAB>2026-01-02 00:00:00.000000000 +0000`, `@@ -0,0 +1 @@`, `+hi`):

| time, line ends | git 2.53.0 | rifty |
|---|---|---|
| `1970-01-01 00:00:00.000000000 +0000`, LF | 0, `n` made | 0, same |
| the same, CRLF | 0, `n` made | 1, `error: n: No such file or directory` |
| `2026-01-01 00:00:00.000000000 +0000`, LF or CRLF | 0, `n` made | 1, `error: n: No such file or directory` |

Loud, nothing written. Reach: a `diff -uN` saved with CRLF; tools that write another time for a missing file.

## Question

What does git do with `@@ -0,0` where the file is there and empty, or there with lines? Measure first.

## Challenge

challenge: none — factual capture.
