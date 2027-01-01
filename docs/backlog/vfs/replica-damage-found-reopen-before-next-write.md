---
area: vfs
status: draft
title: A reopen after a read has found a damaged replica segment and before the next commit finds the whole project unavailable
created: 2026-12-31
why: the running tab still holds the files; closed before its next commit, the project reopens empty (`corrupt`) or the store does not open
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0425-persist-workbench-trees-as-validated-opfs-segments.md, docs/backlog/vfs/reference/replica-damaged-segment-reopen-probe.md]
code: [packages/vfs/src/opfs-replica-store.ts, packages/vfs/src/opfs-replica-head.fault.test.ts]
---

## Context

A paired read that finds a listed segment damaged has the next commit write the whole tree
(`opfs-replica-head.fault.test.ts`). Observed before that commit (probe and output, damage put on the
disk by the probe: `reference/replica-damaged-segment-reopen-probe.md`):

**An append in flight.** The read finds the damage while HEAD is being replaced: HEAD lands, the
commit fails, `flush().total` is 1. Then a reopen; "prior HEAD" = the HEAD from before the append put
back by hand. `/dep` and `/other` are in segments of their own, `/final` is the append:

| Segment of `/dep` | reopen, HEAD landed | reopen, prior HEAD |
|---|---|---|
| zeroed, one byte changed, or missing | `corrupt`; `/dep`, `/other`, `/final` absent | the same |
| content unreadable each time | throws `OpfsPreloadError` | the same |
| content read failed once, bytes intact | all three there | `/final` absent |

**Nothing in flight.** The read rejects, `flush().total` is 0, and after `closeAll()` the project
reopens `corrupt`.

**A tree in flight.** Its HEAD has landed and its commit waits for a read still on the old segment. A
second read finds the new segment damaged: `flush().total` is 0 all the same, and the project reopens
`corrupt`.

Also there: a tree byte for byte equal to the old segment has its name, so a late failed read of the
old file asks for one more tree; without room for it the next save is refused (`total` 1).

## Question

Once a read has found the damage, should the store write the tree from memory at once, or at the next
`flush()`, without waiting for a write? Not measured: the cost of a whole tree there, and what happens
when the disk refuses it.
