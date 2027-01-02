---
area: shell
status: draft
title: shell git apply makes the new file of a diff -u whatever its time
created: 2026-12-31
why: a `diff -u` that names a new file on both sides applies only with the time 0 and LF; git goes by `@@ -0,0`
sources: [git 2.53.0 on Linux, docs/public/compat/git.md, docs/backlog/shell/reference/git-records-2027-01-02.mts]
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

Without a time on either line (`--- a/n`, `+++ b/n`) and no `n`: git 0, `n` made; rifty 1, the same error.

`n` there, the same hunk (review of #2175; rows `reference/git-records-2027-01-02.mts`, main `bbd24cd9be`), rifty as git:

| `n`, old time | git 2.53.0 and rifty |
|---|---|
| empty, 2026 | 0, `n` = `hi` |
| one line, 2026 | 1, `error: patch failed: n:0`, `error: n: patch does not apply` |
| empty or one line, time 0 with LF | 1, `error: n: already exists in working directory` |

## Question

None left: only a missing `n` differs. Make it where the hunk has no old lines and the file is not there, whatever
the time or the line ends; the rows above stay.

## Challenge

challenge: none — factual capture.
