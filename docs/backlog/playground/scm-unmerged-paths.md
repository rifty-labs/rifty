---
area: playground
status: draft
title: Source Control reports an unresolved conflict as two ordinary edits
created: 2026-12-29
why: The same conflicted file appears staged and modified, hiding that the user must resolve it.
sources: [Git 2.53.0 and 2.56.1 repositories opened with createPlaygroundScmAdapter, PR #2088]
code: [packages/workbench/src/workbench/internal/playground-scm.ts]
---

## Context

In a new repository commit `base` in `f`, replace it with `theirs`, run `git stash push`,
commit `ours` in `f`, then `git stash apply --index`. Both Git versions report a conflict.
`git status` reports `Unmerged paths` and `both modified: f`.

Open that tree in Source Control. The Workbench adapter's `snapshot().changes` has
`/f` twice, `MM` in `staged` and `MM` in `working`. Same on conflicts from
`cherry-pick`, `revert` and `pull --no-rebase` in the host's Git.
`changesFromStatus` and the action check `statusLines` read the ordinary status
matrix without index stages. Terminal conflict reporting in #2088 is separate.
