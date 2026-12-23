---
area: vfs
status: draft
title: A replica batch behind a commit in flight has no size bound
created: 2026-12-23
why: Writes that outpace OPFS commits grow the next replica batch, and its transient capture copy, without limit; the gather caps (ADR-0643) bound an idle gather only
sources: [docs/adr/vfs/0643-gather-opfs-replica-batches-for-a-bounded-window.md, docs/adr/vfs/0425-persist-workbench-trees-as-validated-opfs-segments.md, docs/backlog/vfs/opfs-persist-by-range.md]
code: [packages/vfs/src/opfs-drain-scheduler.ts, packages/vfs/src/opfs-sync.ts]
---

## Context

Found in the cross-review of PR #1083 (ADR-0643), branch `t3/speed-opfs-drain-coalesce`.
`OpfsDrainScheduler.admitBatch` takes every ready op (`this.ready.splice(0)`): a batch is never
split, because its capture reads the live tree at admission — a part would carry later ops' bytes
and HEAD would stop being a prefix. So ops that arrive in one task, or while a commit runs, join
the next batch whole (main's rule, unchanged by ADR-0643). The capture copies each touched file
plus the encoded segment, ~2× the batch's bytes, transiently.

Reported by a cross-review probe (shipped scheduler, store and codec over a supplied native side,
2026-12-23; probe not committed): one held native write and a task yield between 1 MiB files →
one 50,341,696-byte segment (48 MiB); one synchronous task → one batch of 5,048 ops / 50,331,649
capture bytes. Committed row: `opfs-replica-gather.fault.test.ts` "behind a commit in flight the
next batch carries everything that arrived, past both caps" — a held commit, then 4,824 ops /
~24 MiB arriving behind it over 24 gather windows land as one batch.

Real installs stay far below: largest capture counted on `npm install express` / `pnpm add
express`, persisted Workbench, 1.94 MB (PR #1083 body). A commit costs ~6 ms + 5.4 ms/MB, so the
batch grows without bound only when writes outpace ~185 MB/s.

## Question

Is a hard bound on a replica batch (ops and bytes) a product requirement, and if so what carries
it? ADR-0643 names writer back-pressure (the writer waits while a batch is over its cap). Unspiked
ideas from the review, not facts: the owner holding a guest's sync-ring reply; a capture that does
not read the live tree. No spike or measurement exists for any of them.
