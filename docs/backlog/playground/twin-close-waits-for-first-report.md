---
area: playground
status: draft
title: Closing a project waits up to 30 s for each report of a twin's save
created: 2026-12-31
why: on a disk that has just fallen silent the close hangs until the store's report time, though the wait for the save itself ends at once
sources: [https://github.com/rifty-labs/rifty/pull/2207, docs/adr/vfs/0358-bounded-per-path-parallel-opfs-write-through-drain-with-ancestor-fencing-and-stamp-barrier.md]
code: [packages/workbench/src/workers/twin-save.ts, packages/npm-client/src/twin-delivery.ts]
---

## Context

`twinSave().flush()` and `refused()` read the ledger by `store.flush()`, which answers a silent write after its
report time (30 s, ADR-0358). Closing the project aborts the wait for the write's real end, not such a report;
`TwinDelivery.close()` waits for both calls. So a close within 30 s of the disk falling silent takes the rest
of the 30 s. Measured on `main` before #2207, a report time of 1500 ms: 1502 ms when the disk fell silent while
the refused batch was written again.

An abort cannot simply skip the report: what the refused batch took along is found in it. Missing: a read of
the ledger that does not wait.

Dedup: no match in `docs/backlog`, `traps.md` or ADR §Declined concepts (grep `closeTwins`, `report time`,
2026-12-31).

## Challenge

challenge: not run — a factual capture (README §Challenge).
