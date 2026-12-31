---
area: shell
status: draft
title: shell git apply ends a file name at a CR as git does
created: 2026-12-31
why: a CR inside a name of a patch is part of the name to rifty; git ends the name there, so rifty writes another file with exit 0
sources: [git 2.53.0 on Linux, docs/public/compat/git.md]
code: [packages/shell/src/commands/_git-patch.ts]
---

## Context

Found by the reviews of A21 and A22. `nameOf` and `namedTwice` take off a CR at the end of the line only.
Probe (scratch repo, files `x`, `x<CR>y`, `s`, each `a\n`; hunk `-a` `+b`, for a new file `+b`):

| patch | git 2.53.0 | rifty |
|---|---|---|
| `diff -u`: `--- a/x<CR>y`, `+++ b/x<CR>y` | 0, `x` = `b` | 0, `x<CR>y` = `b` |
| the same names in `diff --git`, `---`, `+++` | 0, `x` = `b` | 0, `x<CR>y` = `b` |
| `--- /dev/null`, `+++ b/s<CR>n` | 1, `error: s: already exists in working directory` | 0, new file `s<CR>n` |
| a CR in one of the two names of `diff -u` | 0, `x` = `b` | 128, `git.apply.rename` |

Silent, another file. As on main before A21 and A22. Reach: a damaged or hand-made patch; `git diff` puts
a name with a CR in quotes, which rifty refuses (`git.apply.path`).

## Question

End the name at the CR as git does, or refuse it (`git.apply.path`) as a NUL is refused?

## Challenge

challenge: none — factual capture.
