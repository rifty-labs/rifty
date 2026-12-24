---
area: shell
status: draft
title: git checkout / git switch do not say where the branch stands to its upstream
created: 2026-12-24
why: after a clone git tells on every switch whether there is something to push or pull; rifty is silent
sources: [host git 2.53.0 beside rifty]
code: [packages/git/src/switch-ref.ts, packages/git/src/left-behind.ts, packages/shell/src/commands/_git-checkout.ts]
---

## Context

`git checkout main`, `main` following `origin/main`; git 2.53.0 on stdout:

| State | git | rifty |
|---|---|---|
| equal | `Your branch is up to date with 'origin/main'.` | nothing |
| ahead | `Your branch is ahead of 'origin/main' by 1 commit.` + `  (use "git push" to publish your local commits)` | nothing |
| behind | `Your branch is behind 'origin/main' by 1 commit, and can be fast-forwarded.` + `  (use "git pull" to update your local branch)` | nothing |
| upstream deleted | `Your branch is based on 'origin/main', but the upstream is gone.` + `  (use "git branch --unset-upstream" to fixup)` | nothing |

`git status` has the same lines. Contract sketch: one count of commits on each side for both commands;
RED rows go into `packages/shell/tests/git-switch-tree.integration.test.ts`.
