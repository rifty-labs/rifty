---
area: shell
status: draft
title: A merge can give another result than git and exit 0
created: 2026-12-24
why: "Found in the review of #1453, on main before it too: isomorphic-git's three-way merge damages files that are not UTF-8 text and does not see conflicts between renames"
sources: [host git 2.53.0 beside rifty, isomorphic-git mergeTree and mergeBlobs: 1.38.5 and, but for the mode and pull rows, 1.45.16, docs/public/compat/git.md]
code: [packages/git/src/merge.ts, packages/git/src/git.ts, packages/shell/tests/git-work-kept.test.ts]
---

## Context

Each row: rifty exits 0. Uncommitted work is not touched by any of them.

| Case | git 2.53.0 | rifty |
|---|---|---|
| latin1 `x\ncaf\xe9\nb\nc\ny\n`, side changes the first line, main the last; `merge` or `cherry-pick` | 0, byte `e9` stays | `e9` becomes `ef bf bd` |
| the same with a NUL, or an SQLite file changed in two tables | 1, `Cannot merge binary files` | commits damaged bytes |
| a line with a lone CR or U+2028 | 0 | another blob |
| `git mv a s` on side, `git mv a m` on main | 1, rename/rename | both files |
| `git mv a s` on side, `git rm a` on main | 1, rename/delete | `s` |
| a new file in a directory the other branch renamed | 1, file location | stays in the old directory |
| both add the same `s`, executable on side only | 1, add/add | mode 100644 |
| `merge.ff=only` or `pull.rebase=true` in `~/.gitconfig` or an `[include]`d file | as in `.git/config` | not read |
| `branch.<name>.mergeoptions = --no-ff` | a merge commit | passed over |
| `pull --rebase` after the remote branch was moved back, nothing new on it | drops the commits taken back, by its reflog | they stay under yours |
| a path with `-merge` in `.gitattributes` | 1 | merged line by line |
| `MERGE_HEAD` left by git | 128 | merges |
| `remote.origin.fetch` that writes the current branch, then `pull` | 0, files follow | the branch moves, the files do not |

Refused with a wrong reason, nothing lost: `merge` of a short sha or `side~1`, `merge` of branches with
two merge bases, without `--ff-only` (`Merges with conflicts are not supported yet`; 1.38.5 took one of them), `merge` and `pull` on a detached or unborn HEAD, a file against a directory.

Refused by name, where git goes on: a `pull` that needs a rebase; `pull.autostash` or `rebase.autostash` over
an edit when `pull` is to rebase. When it merges, they and `merge.autostash` are passed over: an edit in the way refuses the merge.

Conflict state itself (markers, `MERGE_HEAD`, `--abort`, `--continue`):
`shell/git-state-workflows-reflog-conflicts-patches`.
