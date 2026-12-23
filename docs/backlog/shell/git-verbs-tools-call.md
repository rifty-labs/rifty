---
area: shell
status: draft
title: "git answers the verbs and flags simple-git and lint-staged call"
created: 2026-12-23
why: some answers are wrong with status 0, and a tool trusts them; `rev-parse`, `ls-files` and others are missing
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md]
code: [packages/shell/src/commands/git.ts]
---

## Context

Evidence §git verbs. First the silent ones (`status -z`, `status -b`, `branch --show-current`,
`branch -v`, a name `status --porcelain` must quote): a flag git has and rifty lacks must refuse by name, in every verb. Creating a branch is
[git-branch-create-silently-ignored](git-branch-create-silently-ignored.md). Then the missing verbs.
