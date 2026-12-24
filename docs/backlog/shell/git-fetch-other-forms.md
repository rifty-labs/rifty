---
area: shell
status: draft
title: git fetch fails when the followed branch is gone on the server, and other rarer forms
created: 2026-12-24
why: after a merged PR whose branch the server deleted, `git fetch -p` says `Could not find refs/heads/<branch>` (128) and prunes nothing
sources: [host git 2.53.0 and 2.56.1 beside rifty, review of PR 1490]
code: [packages/git/src/fetch-plan.ts, packages/git/src/git.ts, packages/git/src/merge.ts]
---

## Context

| Case | git | rifty |
|---|---|---|
| `git fetch [-p]`, the current branch's upstream deleted on the server | 0, the rest fetched and pruned | 128, nothing fetched |
| the same, `git pull` | 1, `Your configuration specifies to merge with the ref …` | 128, `Could not find …` |
| the server's HEAD names a branch that is not there, `git fetch` where nothing is followed | 0 | fails |
| `git pull` without any remote | 1, `There is no tracking information …` | 128, `The function requires a "remote OR url" parameter …` |
| `git merge` on a detached HEAD | merges | 128, `Cannot read properties of undefined` |
| `git remote remove origin` | deletes `origin/*` | leaves them |
| `git fetch origin +side:refs/remotes/origin/side` | writes that ref | 128, `Could not find +side.` |
| the first `git fetch` of a remote added by hand with one branch | makes `<remote>/HEAD` | does not |

`planFetch` decides what is asked for; the first two need what the server has before that.
