---
area: shell
status: draft
title: "git answers the verbs and flags simple-git and lint-staged call"
created: 2026-12-23
why: some answers are wrong with status 0, and a tool trusts them; `ls-files`, `rev-list` and others are missing
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md]
code: [packages/shell/src/commands/git.ts]
---

## Context

Evidence §git verbs. First the silent ones (`status -z`, `status -b`, `branch --show-current`,
`branch -v`, a name `status --porcelain` must quote): a flag git has and rifty lacks must refuse by
name, in every verb. `git config t.k0 1` writes nothing
(a name with a digit), `git config x.y 'a "b"'` reads back without its quotes, both with status 0;
`status --porcelain a.txt` lists every file; `git push origin main --tags` sends the tags and not
`main` (all PR #1210 review). Creating a branch is
[git-branch-create-silently-ignored](git-branch-create-silently-ignored.md). Then the missing verbs.
`rev-parse --abbrev-ref heads/main` and `tags/v1` keep the prefix git drops; with a tag named as the
branch git answers `heads/main` for `HEAD`, rifty `main` (PR #1226 review).

git is no file on `PATH`, so a tool that looks for the file first misses it: `npm version patch`
bumps the version, commits nothing and warns `the git command was not found` (Workbench, 2026-12-23).
