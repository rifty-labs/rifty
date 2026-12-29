---
area: playground
status: draft
title: A disk silent past 30 s is read as a refusal by most readers of the report
created: 2026-12-29
why: `flush()` reports a write unsettled for 30 s among the failures (ADR-0358) and its readers judge the whole report by `total`; the write goes on and lands
user_story: As a developer working in a Workbench project on a busy disk, I want a slow save to stay a slow save, but today a snapshot restore, an archive step or a package claim that meets a write past 30 s fails or rolls back as if the disk had refused it
sources: [PR-2079, ADR-0279]
code: [packages/workbench/src/workers/playground-catalog-tree.ts, packages/workbench/src/workers/playground-project-authority.ts]
---

## Context

Found beside PR #2079 (2026-12-29). `flush()` lists a write unsettled for 30 s with the refused ones (ADR-0358). The worst case
is gone: the first edit of a clean Scratch beside a silent disk closed the project for good (ADR-0279, correction 2026-12-29;
`slow-disk-project.fault.test.ts`, `slow-disk-project.spec.ts`). The edit itself still answers with an error, on purpose. How
often a write takes 30 s: `twin.ensure` waited 28.5 s and 33.5 s in the profiled persistent `pnpm install` of Excalidraw (load
21-55, profiler on). No failing scenario is known for the readers below.

Readers that take any entry of the report for a refusal (`total > 0`):

- `workers/playground-catalog-tree.ts` `flushRequired`: catalog, Scratch, save, reset, archive steps (about 60 calls, most in
  `playground-project-authority.ts`): the operation fails and rolls back; the rollback itself no longer closes the project
- `workers/playground-session-tools-owner.ts`, `workers/playground-archive-integration.ts`
- `workers/workbench-owner-runtime.ts`, `workers/workbench-owner-storage.ts`, `workers/workbench-project-runtime.ts`,
  `workers/workbench-project-store.ts`
- `workers/owner-package-state.ts`, `workers/package-acquisition-authority.ts`
- `glue/owner-vfs-ipc.ts`, `glue/dep-snapshot-application.ts`, `glue/install-stamp-authority.ts`
- runtime-js `worker-fs-rpc.ts` `checkedRuntimeFsFlush` (no-COI commands and receipts)

`PersistFailure.unsettled` tells the two apart. What the 30 s mean to each reader is not decided here.

Dedup (2026-12-29): `playground/workbench-persistence-health-propagation` and `*/fault-honest-opfs-persistence` do not name it.

## Challenge

challenge: 2026-12-29 — none (finding capture; README §Challenge)
