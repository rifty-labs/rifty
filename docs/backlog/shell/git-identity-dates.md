---
area: shell
status: draft
title: git commit and git tag drop a date with a zone and take the committer from the author's variables
created: 2026-12-24
why: a script that fixes `GIT_COMMITTER_DATE` to get the same commit twice gets the current time, status 0
sources: [host git 2.53.0 beside rifty, review of PR 1490]
code: [packages/shell/src/commands/git.ts]
---

## Context

`identityFrom` / `committerFrom` read `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE` only as bare seconds.

| Case | git 2.53.0 | rifty |
|---|---|---|
| `GIT_COMMITTER_DATE='1600000000 +0200'` | that moment, that zone | the current time, UTC |
| only `GIT_AUTHOR_NAME`/`_EMAIL` set, `user.*` in the config | committer and tagger from the config | from the author's variables |
| no identity anywhere | exit 128 where the host gives none | `rifty@localhost` |

To do: dates as `git help commit` lists them, a form rifty does not read refused by name; the
committer from `GIT_COMMITTER_*`, then the config. Same function for `commit`, `merge`, `revert`, `tag`.
