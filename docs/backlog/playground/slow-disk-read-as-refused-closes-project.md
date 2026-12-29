---
area: playground
status: draft
title: A disk silent past 30 s is read as a refusal; the first edit then closes the project
created: 2026-12-29
why: `flush()` reports a write unsettled for 30 s among the failures (ADR-0358) and its readers judge the whole report by `total`; the write goes on and lands
user_story: As a developer editing a Workbench project on a busy disk, I want a slow save to stay a slow save, but today my first edit answers with an error and every later one with "Playground project authority is closed", though the disk has everything
sources: [PR-2079]
code: [packages/workbench/src/workers/playground-catalog-tree.ts, packages/workbench/src/workers/playground-project-authority.ts]
---

## Context

Found beside PR #2079 (2026-12-29). Probe on the real `createPlaygroundProjectAuthority` over the real replica store, native
writes held, `ioReportTimeoutMs: 30` for 30 s: `recordMutation` of the first edit of a clean Scratch rejects with `2 unhealed
persistence failure(s): OPFS write did not settle`, its rollback meets the same report and closes the authority. The disk goes
on, `flush()` then answers 0, and the next edit is `Playground project authority is closed`. No package or install is involved.
Not seen in a browser. How often a write takes 30 s: `twin.ensure` waited 28.5 s and 33.5 s in the profiled persistent
`pnpm install` of Excalidraw (load 21-55, profiler on).

Readers that take any entry of the report for a refusal (`total > 0`):

- `workers/playground-catalog-tree.ts` `flushRequired`: catalog, Scratch, save, reset, archive steps (about 60 calls, most in
  `playground-project-authority.ts`); the rollback closes the project
- `workers/playground-session-tools-owner.ts`, `workers/playground-archive-integration.ts`
- `workers/workbench-owner-runtime.ts`, `workers/workbench-owner-storage.ts`, `workers/workbench-project-runtime.ts`,
  `workers/workbench-project-store.ts`
- `workers/owner-package-state.ts`, `workers/package-acquisition-authority.ts`
- `glue/owner-vfs-ipc.ts`, `glue/dep-snapshot-application.ts`, `glue/install-stamp-authority.ts`
- runtime-js `worker-fs-rpc.ts` `checkedRuntimeFsFlush` (no-COI commands and receipts)

The ledger tells the two apart (`provisional` in `opfs-persist-ledger.ts`); its report does not. A record may also stay
provisional after its refusal: on the files layout a refused recursive removal under a newer provisional `mkdir` of the same
path (review of PR #2079). What the 30 s mean to each reader is not decided here.

Dedup (2026-12-29): `playground/workbench-persistence-health-propagation` and `*/fault-honest-opfs-persistence` do not name it.

## Challenge

challenge: 2026-12-29 — none (finding capture; README §Challenge)
