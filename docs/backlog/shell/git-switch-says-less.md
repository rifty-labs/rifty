---
area: shell
status: draft
title: git checkout / git switch leave out messages and the remote-branch shorthand
created: 2026-12-24
why: commits made on a detached HEAD are left without a warning, and rifty has no reflog to find them; `git checkout <branch>` after a clone does not find `origin/<branch>`
sources: [host git 2.53.0 beside rifty, packages/shell/tests/git-switch-tree.integration.test.ts]
code: [packages/git/src/switch-ref.ts, packages/shell/src/commands/_git-checkout.ts, packages/shell/src/commands/_git-switch.ts]
---

## Context

| Command | git 2.53.0 | rifty |
|---|---|---|
| `checkout main` from a detached HEAD | stderr first: `Previous HEAD position was <id> <subject>` | nothing |
| the same, with commits no branch holds | `Warning: you are leaving 1 commit behind, not connected to any of your branches: …` | nothing |
| `checkout <commit>` from a detached HEAD | `Previous HEAD position…`, `HEAD is now at…` | the whole detached-HEAD advice again |
| `checkout x`, only `origin/x` exists | creates `x`, tracking `origin/x` | `error: pathspec 'x' did not match…`, exit 1 |
| `checkout main` with an upstream | stdout: `Your branch is up to date with 'origin/main'.` | nothing |
| any switch, a carried-over file that became a link / got only another mode / has a non-ASCII name | stdout: `T`, `M`, the name quoted | `M`, no line, the name as is |
| `checkout -f` on an unborn branch | `fatal: You are on a branch yet to be born` | `fatal: Could not find refs/heads/<name>.` |

Contract sketch: the commits left behind = reachable from the old HEAD and from no ref. RED rows go
into the table test beside git.
