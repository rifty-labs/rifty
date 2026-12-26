---
area: vfs
status: draft
title: After a failed replica commit, a later batch that fits appends without it and HEAD is no prefix
created: 2026-12-26
why: ADR-0682 acknowledges fsync before its batch lands, so the prefix property is the whole crash contract; after a failed commit (quota, I/O) a later small batch still appends and a reopen can show later writes without earlier ones — reported, not prevented
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0682-a-sync-request-joins-the-replica-s-spaced-batch.md, docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/adr/vfs/0425-persist-workbench-trees-as-validated-opfs-segments.md]
code: [packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-replica-store.ts, packages/vfs/src/opfs-persist-ledger.ts]
---

## Context

Replica layout (ADR-0425): a failed commit is recorded in the persist-failure ledger and not retried.
The next commit is told the ledger is not empty (`persistReplicaBatch`, `unsaved`). It writes the
whole tree as a base (which heals every ledger entry) when its batch is large, grew, or does not fit
(`opfs-replica-store.ts` `due`: "only the whole tree repairs paths an earlier commit lost"); a batch
that fits appends its own paths' images without the failed ops. ADR-0643 §4: "after a reported failure
HEAD is not a prefix — the dirty `flush()` report is the signal". Since ADR-0682 a guest also gets
`EIO` at the next `fsync` of that file or a file under a failed directory. A program that neither
syncs it again nor sees a `flush()` report learns nothing; the signal clears once a later commit
lands the path (ledger heal).

Before ADR-0682 an `fsync` that returned had its batch landed, so a guest database's order rested on
its own sync points; now it rests on the prefix. A database whose journal batch failed and whose next
transaction's small batch appends could reopen inconsistent — not observed, no row; follows from the
above. The epic's `goal.md` has no row for this case.

Analogues (external, not verified here): Linux reports a write-back error at the next `fsync` and
goes on (ADR-0682 §Context); ext4's `errors=remount-ro` stops writes after an error.

## Question

After a failed replica commit, what should a user and a guest program see (quota exhausted mid
`pnpm add`, then reload), and may a later commit land without the failed one?
