---
area: vfs
status: draft
title: A damaged replica segment a read has found is repaired only by the next write; a reopen before it loses the whole project
created: 2026-12-31
why: the running tab still holds every file, yet nothing writes them again until the program's next write; closed before it, the project reopens empty (`corrupt`) or the store does not open, files of undamaged segments included
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0425-persist-workbench-trees-as-validated-opfs-segments.md, docs/backlog/vfs/reference/replica-damaged-segment-reopen-probe.md]
code: [packages/vfs/src/opfs-replica-store.ts, packages/vfs/src/opfs-replica-head.fault.test.ts]
---

## Context

A paired read that finds a listed segment damaged sets `#forceBase` (`opfs-replica-store.ts`): the
next commit writes the whole tree. Nothing schedules that commit. `flush()` and `closeAll()` with
nothing pending write nothing.

The sharpest case (#2205): the read finds the damage while the HEAD of an append is being replaced.
HEAD lands, the commit fails, `flush().total` is 1. Then a reopen with no further write.

Repro (probe and output: `reference/replica-damaged-segment-reopen-probe.md`): `/dep` and `/other` in
segments of their own; the refused `flush()` of `/final`, then `OpfsReplicaStore.open` on the same
files. With and without a refused tree before it (same result); "prior HEAD" = the HEAD from before
the append put back by hand:

| Segment of `/dep` | reopen, HEAD landed | reopen, prior HEAD |
|---|---|---|
| zeroed, one byte changed, or missing | `corrupt`, empty tree: `/dep`, `/other`, `/final` absent | the same |
| content unreadable (`NotReadableError`) each time | `OpfsPreloadError`, the store does not open | the same |
| content read failed once, bytes intact | everything there, `/final` too | `/final` lost |

So the landed HEAD costs nothing over the prior one, which lists the same damaged segment: replay
needs every listed segment (`replica-one-damaged-segment-loses-project.md`).

With no append in flight the window is the same, but the report is clean: the read rejects,
`flush().total` is 0, and after `closeAll()` the project reopens `corrupt` (same probe, last case).

Damage was put on the disk by the test; no user report of it.

## Question

Once a read has found the damage, should the store write the tree from memory at once, or at the
next `flush()`, without waiting for a write? Not measured: the cost of a whole tree there, and what
happens when the disk refuses it.
