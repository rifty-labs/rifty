---
area: playground
status: draft
title: "SCM mutations enter the package FIFO without the project-VFS admission gate"
created: 2026-12-26
why: "every other project-VFS writer is ordered at the admission gate and counted by the publication barrier (ADR-0667 §Entry points); SCM writes are neither"
sources: [docs/adr/perf/0667-an-owner-write-whose-every-stage-answers-synchronously-is-answered-in-its-turn.md]
code: [packages/workbench/src/workers/playground-session-tools-owner.ts, packages/workbench/src/workers/workbench-project-vfs.ts]
---

## Context

`mutateScm` (`playground-session-tools-owner.ts`, stage/unstage/discard/commit) takes its
repository turn (`queuedRepositoryTurn`), then calls `options.packages.mutations.guardedMutation`
directly, not `projectVfs.mutationGuard`. So, code reading, same on main:

- a guest write arriving while a barrier holds the gate (archive export's `readConsistent`,
  session flush) waits there; an SCM operation requested after it enters the package FIFO once its
  repository turn is free, ahead of the held write;
- it skips `queueOf`: no `fatalError` / closed check, not in `publicationAdmissions`, so a
  `publicationBarrier` does not wait for an SCM write in flight.

Reachability: an SCM action in the panel during an archive export or session flush while a guest
(dev server) write is held. Repro not attempted.

## Question

Which order and publication does a user see for an SCM action and a guest or page write that
overlap a barrier (a discard requested after a held dev-server write: which bytes stay; does the
barrier's publication include the SCM write)?
