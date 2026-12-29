---
area: shell
status: draft
title: Failed stash push or drop can split the ref and reflog
created: 2026-12-17
why: After a storage failure, the listed stash and refs/stash can disagree.
sources: [Node 24.16.0, isomorphic-git 1.38.5, ADR-0357]
code: [packages/git/src/git-stash.ts, packages/git/src/stash-log.ts]
---

## Context

`refs/stash` and `logs/refs/stash` are separate writes. Store, push and drop
write and sync the ref first, then the log (last drop removes the log first).
A reported failure attempts to put both back. Closing the tab between writes
or failure of the repair can leave the ref ahead of the log.

Git 2.53 and rifty list the old entries in that window, and rifty derives
both files from the log on the next store or drop (see `stash-log.test.ts`).
Native `git rev-parse stash@{0}` can still warn and give the ref instead.
