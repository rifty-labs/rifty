---
area: shell
status: draft
title: Failed stash push or drop can split the ref and reflog
created: 2026-12-17
why: After a storage failure, the listed stash and refs/stash can disagree.
sources: [Node 24.16.0, isomorphic-git 1.38.5, ADR-0357]
code: [packages/git/src/git.ts, packages/git/src/git-stash.ts, packages/git/src/exact-read-failures.ts]
---

## Context

On 1eb6d5a58 and 0f9acf1b5, use `makeGit` over
`vfsToGitFs(linkView(new MemoryFsSync()))` with author identity. Commit
a file, edit it and call `g.stash('push')`. During `g.stash('drop')`,
reject the adapter's readFile of .git/logs/refs/stash with EIO only
when .git/refs/stash is already absent. Restore normal reads.

Drop rejects with the injected error. The ref is gone, the log remains,
and `g.stash('list')` still reports one entry. Apply on 0f9acf1b5 reports
“No stash entries found.” The dependency's _stashDrop removes the ref
before rereading the log. The read failure reaches the caller, distinct
from the swallowed writes in `shell/isogit-write-failure-swallows`.

Push also reads the log after moving the ref. On 1eb6d5a58 and cf674b2a0,
push an edit with message first, edit again, then fail the same log read
with EIO during `g.stash('push', 'second')`. Push rejects, refs/stash
changes, and after restoring reads the list still shows only first.
