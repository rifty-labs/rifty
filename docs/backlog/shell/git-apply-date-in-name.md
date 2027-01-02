---
area: shell
status: draft
title: shell git apply takes a file with a date or a time in its name
created: 2026-12-31
why: a whole `git diff` of a file such as `log 2026-01-01.txt` is refused (`git.apply.path`); git applies it
sources: [git 2.53.0 on Linux, docs/public/compat/git.md, docs/backlog/shell/reference/git-records-2027-01-02.mts]
code: [packages/shell/src/commands/_git-patch.ts]
---

## Context

Found by the review of A21; the same on main before it. `nameOf` refuses a date or a time after a space where
no tab ends the name: in `diff -u` it can be the time of the file. `namedTwice` reads the `diff --git` line
through it, where no time stands and git writes no tab. Probe (one file, `a\n` to `b\n`, patch of `git diff`):

| file | git 2.53.0 | rifty |
|---|---|---|
| `log 2026-01-01.txt` | 0, applied | 128, `git.apply.path` |
| `run 12:34:56.txt` | 0, applied | 128, `git.apply.path` |
| `log-2026-01-01.txt`, `2026-01-01 log.txt` | 0, applied | 0, same |

Loud, nothing written. Reach: any repository with such names, undamaged patches.

Not only `namedTwice`: `nameOf` refuses the `---`/`+++` lines of such a file too where no tab ends the name, and rifty's
own `git diff` writes none (git 2.53.0 ends them with a tab). Applied by rifty,
without the `diff --git` line: git's patch 0, rifty's 128 `git.apply.path`; git applies both. Review of #2175; rows
`reference/git-records-2027-01-02.mts` (main `bbd24cd9be`).

## Question

None: the date check is for `plain` (a `diff -u` without `diff --git`) alone, not a fix of `namedTwice` only. In `diff
-u` without a tab the refusal stays.

## Challenge

challenge: none — factual capture.
