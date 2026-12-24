---
area: shell
status: draft
title: git fetch brings no new tags by itself and leaves no FETCH_HEAD
created: 2026-12-24
why: after a release upstream `git fetch; git describe` or `git checkout v2` does not know the tag; scripts read FETCH_HEAD after `git fetch origin <branch>`
sources: [host git 2.53.0 beside rifty, review of PR 1490]
code: [packages/git/src/git.ts, packages/git/src/one-branch.ts]
---

## Context

| Case | git 2.53.0 | rifty |
|---|---|---|
| a new tag on a fetched branch, then `git fetch` | the tag comes along | it does not |
| `git fetch origin side; git tag x FETCH_HEAD` | tags the commit fetched | exit 128, no such name |
| `git fetch --tags` in a clone of one branch | that branch and the tags | the other branches' commits too |

`followOneBranch` already picks the tags of the commits a clone has: the same after any fetch, unless
`--no-tags` or `remote.<name>.tagOpt` says otherwise.
