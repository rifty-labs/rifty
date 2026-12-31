---
area: vfs
status: draft
title: One damaged replica segment makes the whole project unavailable at reopen, files of undamaged segments included
created: 2026-12-31
why: one changed byte in one listed segment and the project reopens empty (`corrupt`), or the store does not open when the segment cannot be read; the files whose bytes are whole on the disk are not offered to the user
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0425-persist-workbench-trees-as-validated-opfs-segments.md, docs/backlog/vfs/reference/replica-damaged-segment-reopen-probe.md]
code: [packages/vfs/src/opfs-replica-store.ts, packages/vfs/src/opfs-replica-codec.ts]
---

## Context

`load` (`opfs-replica-store.ts`) replays every segment HEAD lists. One that is missing or fails its
check throws `ReplicaCorruptionError`: `open` answers an empty tree and `layoutIssue.kind`
`corrupt`. One that cannot be read throws `OpfsPreloadError`: the store does not open. As decided in
ADR-0425 §4: replay validates the whole tree before publishing any of it; invalid state is a cold
restoration with a diagnosis. The old segment files stay on the disk, but the next write replaces HEAD,
the only list of them.

Observed (probe and output: `reference/replica-damaged-segment-reopen-probe.md`): `/dep` in one
segment, `/other` in another, only the segment of `/dep` damaged.

| Damage | Reopen |
|---|---|
| zeroed, one byte changed, or missing | `corrupt`; `/dep` and `/other` absent |
| cannot be read (`NotReadableError`) | `OpfsPreloadError`; nothing opens |

Not a regression of #2205: the same with the HEAD from before its append. Damage was put on the disk
by the probe; no user report of it.

## Question

What should the user get when one listed segment is damaged: the empty project with the diagnosis,
as now, or also the files of the undamaged segments, marked as incomplete? A later segment can hold a
newer state of a path or its deletion, so a partial tree can show stale or deleted files.
