---
area: playground
status: draft
title: Workbench drops the command-end report of failed saves
created: 2026-12-26
why: a command can succeed while a user edit remains unsaved and a later durability request fails
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0425-persist-workbench-trees-as-validated-opfs-segments.md, docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/adr/vfs/0682-a-sync-request-joins-the-replica-s-spaced-batch.md]
code: [packages/workbench/src/workers/workbench-project-runtime.ts, packages/workbench/src/workers/owner-package-restore-failure.fault.test.ts, packages/workbench/src/glue/owner-vfs-ipc.ts]
---

## Context

Code read (#1611 review, 2026-12-26). At command end (ADR-0643 §6), `beforeExit` in
`workbench-project-runtime.ts` calls `void options.authority.flush()` and drops the report.
This call sends no health event. Install-specific warnings are separate. A later flush,
Save receipt or `fsync` on the affected file (`EIO`) can reveal the failure.
A whole-tree commit can save the edit (ADR-0425). Later batches also carry failed paths
until saved if a sync request covered an operation in the failed batch or that batch
already carried a failure (ADR-0682 §4).

Worker repro (#1746, `owner-package-restore-failure.fault.test.ts`, “mixed batch”). A refused
OPFS segment contained a user edit to `package.json` and npm's files. The retry exited 0 and restored
the lock and `ms`. The owner durability request still reported `persistence-failure` for the manifest.
A fresh mount had the old manifest and no matching install stamp. After an explicit project VFS write,
the owner issued a durable receipt and the edit survived remount. The install stamp still did not match.

The worker test bypasses `beforeExit`. We did not reproduce the dropped report or probe
the terminal and editor UI for this mixed batch. The original `pnpm add <large package>`
near quota and reload scenario remains untested.

## Question

Should a command whose saves failed say so when the prompt returns (terminal line, embedder event,
both), and what does it say once a later batch carries the loss (ADR-0682 §4)?
