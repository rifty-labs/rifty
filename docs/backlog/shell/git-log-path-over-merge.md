---
area: shell
status: draft
title: git log -- <path> lists commits that do not touch the path when history has a merge
created: 2026-12-24
why: History of a file shows merges and foreign commits real git leaves out.
sources: [Node 24.16.0, isomorphic-git 1.38.5 and 1.45.16, git 2.53.0]
code: [packages/git/src/git.ts]
---

## Context

Commits `one`, `t1`, `t2` change `a`; from `one`, `m1`, `m2` change `b`; then a
merge of `t2`. `makeGit().log({ filepath: 'a' })`:

| Dates | git | 1.38.5 | 1.45.16 |
|---|---|---|---|
| 10 s apart | `t2, t1, one` | `Merge, m1, t2, t1, one` | same as 1.38.5 |
| all equal | `t2, t1, one` | `t2, t1, one` | `Merge, m2, t2, m1, t1, one` |

isomorphic-git compares each commit with the next one in date order, not with
its parents. Upstream corrected the order of commits with equal dates, so the
right answer there was an accident and is gone.
