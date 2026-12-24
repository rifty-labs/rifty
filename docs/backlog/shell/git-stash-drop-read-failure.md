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

`refs/stash` and `.git/logs/refs/stash` are two writes. A failure of the
second leaves the first in place; the command rejects.

- Push writes the ref, then reads and writes the log. Use `makeGit` over
  `vfsToGitFs(linkView(new MemoryFsSync()))`, push an edit with message
  first, edit again, fail the last readFile of the log with EIO during
  `g.stash('push', 'second')`: refs/stash is the new stash, the list
  shows only first. The next push names first as the stash before it.
- Drop writes the log, then the ref: fail the writeFile of refs/stash and
  the ref still names the dropped stash. Of the last stash the ref goes
  first: fail the unlink of the log and `list` still shows it.
