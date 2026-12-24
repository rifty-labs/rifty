---
area: shell
status: draft
title: git fetch brings no new tags by itself, and `src:dst` makes no local branch
created: 2026-12-24
why: after a release upstream `git fetch; git checkout v2` does not know the tag; `git fetch origin side:side` says 0 and there is no branch
sources: [host git 2.53.0 beside rifty, review of PR 1490]
code: [packages/git/src/git.ts, packages/git/src/one-branch.ts, packages/shell/src/commands/git.ts]
---

## Context

| Case | git 2.53.0 | rifty |
|---|---|---|
| a new tag on a fetched branch, then `git fetch` | the tag comes along | it does not |
| `git fetch origin side:side` | the branch `side` | exit 0, no branch |
| `git fetch --tags` in a clone of one branch | that branch and the tags | the other branches' commits too |
| `FETCH_HEAD` after a plain `git fetch` | a line for each branch | the first line only |

`followOneBranch` already picks the tags of the commits a clone has: the same after any fetch, unless
`--no-tags` or `remote.<name>.tagOpt` says otherwise.
