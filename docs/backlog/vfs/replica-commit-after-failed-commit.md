---
area: vfs
status: draft
title: After a failed replica commit, a later batch that fits appends without it and HEAD is no prefix
created: 2026-12-26
why: the prefix property is the replica's whole crash contract; after a failed commit (quota, I/O) of ops no sync request covered, a later small batch still appends and a reopen can show later writes without earlier ones — reported, not prevented (covered ops: carried by the next batch, ADR-0682 §4)
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0682-a-sync-request-joins-the-replica-s-spaced-batch.md, docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/adr/vfs/0425-persist-workbench-trees-as-validated-opfs-segments.md]
code: [packages/workbench/src/workers/twin-cache-disk.fault.test.ts, packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-replica-store.ts, packages/vfs/src/opfs-persist-ledger.ts]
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
its own sync points; now it rests on the prefix. Closed for those: the ledger paths a failed batch
lost, when a sync request covered one of its ops, are captured again with each next batch until one
lands (ADR-0682 §4, `sqlite-replica-refused-batch.fault.test.ts`: a SQLite transaction reopened half
applied without it; `opfs-replica-carry.fault.test.ts`).
Outside stash, git objects and refs still need the same `syncFile` calls before dependent writes.
Left: ops no sync covered — a git object whose batch failed, its ref in a later one; write-file-atomic
without `fsync` — as before ADR-0682. The epic's `goal.md` has no row for this case.

Analogues (external, not verified here): Linux reports a write-back error at the next `fsync` and
goes on (ADR-0682 §Context); ext4's `errors=remount-ro` stops writes after an error.

Also open, same case (#1611 review, 2026-12-26):
- A barrier with no op of its own (`flush()`, Save, `restart()`) does not retry the carried paths:
  with the disk back and the program idle, they wait for the program's next write; the report stays
  dirty. Retrying them in a batch of their own would make a barrier a `sync(1)`.
- ADR-0359 progress over a flush that recovers: a batch that failed settles its ops unpersisted,
  and the later batch that carries their paths counts only its own. Reading A: progress counts
  operations settled clean, so an unclean drain never mints `persisted === total` (as shipped).
  Reading B: progress follows what is on the disk, and a landing that carries earlier failures
  completes them. The user picks.

Old bytes lost for good (#2207 review, 2026-12-31): `/log` (512 KB) is on the disk, room for 256 KB.
`rename /log /log.1` is refused, its copy does not fit; then `/log` is written small, by itself, and lands
over the only copy. After a reload `/log` has the 3 new bytes and `/log.1` is not there; the report names
`/log.1` alone. Reproduced on the real store, with and without a twin's cache:
`twin-cache-disk.fault.test.ts`, "leaves of a file whose move was refused before the package what the store
leaves without a twin".

## Question

After a failed replica commit, what should a user and a guest program see (quota exhausted mid
`pnpm add`, then reload), and may a later commit land without the failed one?
