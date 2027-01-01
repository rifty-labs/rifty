---
area: vfs
status: draft
title: One damaged replica segment makes the whole project unavailable at reopen, files of undamaged segments included
created: 2026-12-31
why: one changed byte in one listed segment and the project reopens empty (`corrupt`); when the segment cannot be read, the store does not open
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0425-persist-workbench-trees-as-validated-opfs-segments.md, docs/backlog/vfs/reference/replica-damaged-segment-reopen-probe.md]
code: [packages/vfs/src/opfs-replica-store.ts]
---

## Context

Observed (probe and output: `reference/replica-damaged-segment-reopen-probe.md`): `/dep` in one
segment, `/other` in another, only the segment of `/dep` damaged by the probe.

| Damage | `OpfsReplicaStore.open` |
|---|---|
| zeroed, one byte changed, or missing | `layoutIssue.kind` is `corrupt`; `/dep` and `/other` absent |
| cannot be read (`NotReadableError`) | throws `OpfsPreloadError` |

Decided in ADR-0425 §4: replay validates the whole tree before publishing any of it.

## Question

What should the user get when one listed segment is damaged: the empty project with the diagnosis,
as now, or also the files of the undamaged segments, marked as incomplete?
