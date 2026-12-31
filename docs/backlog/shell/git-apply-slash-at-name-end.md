---
area: shell
status: draft
title: shell git apply refuses a file name with a slash at its end as git does
created: 2026-12-31
why: rifty drops the slash and edits, makes or deletes the file `f` of a patch for `f/`, exit 0; git refuses
sources: [git 2.53.0 on Linux, docs/public/compat/git.md]
code: [packages/shell/src/commands/_git-patch.ts]
---

## Context

Found by the review of A21; the same on main before it. `nameOf` takes empty parts out of a name, the last
one too. Probe (scratch repo, `f` and `dir/f`, each `a\n`):

| patch | git 2.53.0 | rifty |
|---|---|---|
| `--- a/f/`, `+++ b/f/`, `-a` `+b`, with a `diff --git` line or without | 1, `error: f/: Not a directory` | 0, `f` = `b` |
| `--- a/f/`, `+++ /dev/null`, `-a` | 1, `error: f/: Not a directory` | 0, `f` deleted |
| `--- /dev/null`, `+++ b/n/`, `+hi` | 128, `error: invalid path 'n/'` | 0, new file `n` |
| `--- a/dir//f`, `+++ b/dir//f`, `-a` `+b` | 0, `dir/f` = `b` | 0, same |

Silent where git refuses. Reach: a hand-made or damaged patch; `git diff` writes no such name.

## Question

None: refuse a name whose last part is empty (`git.apply.path`), keep `//` inside. Red test first.

## Challenge

challenge: none — factual capture.
