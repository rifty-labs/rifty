---
area: shell
status: draft
title: shell git apply refuses a file name with a slash at its end as git does
created: 2026-12-31
why: rifty drops the slash and edits, makes or deletes the file `f` of a patch for `f/`, exit 0; git refuses
sources: [git 2.53.0 on Linux, docs/public/compat/git.md, docs/backlog/shell/reference/git-records-2027-01-02.mts]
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
| `diff --git a/d//f b/d//f`, `new file mode 100644`, `+++ b/d//f`, `+hi` | 128, `error: git apply: bad git-diff - inconsistent new filename on line 2` | 0, new file `d/f` |
| `diff --git a/dir//f b/dir//f`, `deleted file mode 100644`, `--- a/dir//f`, `-a` | 128, `… inconsistent old filename on line 2` | 0, `dir/f` and `dir` deleted |

Both apply, as git (0, `f` = `b`): the slash in one of `---`/`+++` alone (no `diff --git`), or in the `diff --git` line
alone. The slash everywhere, `git -C dir apply` (`f` outside `dir`): both skip it, 0. So the refusal is not `nameOf`'s,
which reads each name alone: refusing there breaks these rows.

Silent where git refuses. Reach: a hand-made or damaged patch; `git diff` writes no such name. The table's last two
rows and the paragraph above: `reference/git-records-2027-01-02.mts` (main `bbd24cd9be`), from the review of #2175.

## Question

None left: refuse where git does, from the names of one file together (a slash at the end of the name it takes; `//`
where `new file mode` or `deleted file mode` checks it against the `diff --git` line). Red rows first.

## Challenge

challenge: none — factual capture.
