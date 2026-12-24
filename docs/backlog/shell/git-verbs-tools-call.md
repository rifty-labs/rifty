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

Evidence §git verbs. First the silent ones (`status -z`, `status -b`, a name `status --porcelain` must quote): a flag git has and rifty lacks must refuse by
name, in every verb. `git config t.k0 1` writes nothing
(a name with a digit), `git config x.y 'a "b"'` reads back without its quotes, both with status 0;
`status --porcelain a.txt` lists every file (all PR #1210 review). Then the missing verbs.

An option git itself does not have is answered with git's words and 129 in `tag`, `mv`, `clone` and
before the verb (`_git-options.ts`); the other verbs refuse it by name with 128.

An option git itself does not have is answered with git's words and 129 in `commit`
(`_git-options.ts`); the other verbs refuse it by name with 128.

git is no file on `PATH`, so a tool that looks for the file first misses it: `npm version patch`
bumps the version, commits nothing and warns `the git command was not found` (Workbench, 2026-12-23).
