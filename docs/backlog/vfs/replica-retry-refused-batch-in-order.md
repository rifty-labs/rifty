---
area: vfs
status: draft
title: A small write lost with a refused batch — the store writes the batch again whole and in order
created: 2026-12-31
why: a refused Rollup/esbuild cache takes small project writes of its batch along; twin-save writes some of them again from outside the store and misses the rest, and a reload before their next write gives the old content
sources: [https://github.com/rifty-labs/rifty/pull/2207, https://github.com/rifty-labs/rifty/pull/2079, docs/adr/playground/0614-deliver-verified-load-time-twins-through-the-workbench-owner.md, docs/adr/vfs/0682-a-sync-request-joins-the-replica-s-spaced-batch.md]
code: [packages/vfs/src/opfs-persist-ledger.ts, packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-drain-scheduler.ts, packages/workbench/src/workers/twin-save.ts, packages/workbench/src/workers/twin-cache-disk.fault.test.ts]
---

## Question

How does the store write a refused batch again, whole and in the order of its operations, so that a small write
is not lost with a cache or a big file, and no copy on the disk goes before the one that replaces it is saved?

## Context

Audit E04, findings 1 and 2 of #2079's review. `twinSave().refused()` asks the store to write again, in one batch,
every project path that was not unsaved before the package. Lost, and only the store's report says so:

1. A small write still pending when that earlier report listed it, or a small rewrite of a path refused before,
   then refused with the cache: its path is taken for one the disk had refused on its own.
2. A small write of the cache's batch, when a file too big for the disk is refused by its own batch before the
   cache is removed: the two go again together. The same with two refused caches, the small file in the batch of
   one and the big file in the other's; and with the big file in the cache's own batch, a new empty directory too.
3. The removed cache's own paths stay in the report when a big file shares the batch of its removal.

Red rows for 1–3: `reference/refused-twin-batch-acceptance.md`.

### Four rounds of #2207: not from outside the store

`twin-save` sees paths that failed, not operations. It tried halves; smallest first with removals last; whole
groups of batches that share a path; the batch of `main` and then a second one. Each cut a program's operation in
two, and the part that landed wiped the only copy of a big file that `main` keeps. A second batch is a retry in
parts too. The order of the operations is known in the store alone.

What the answer has to live through, each on the real store, the big file on the disk and no room for its copy.
Rows of `twin-cache-disk.fault.test.ts` ("keeps the only copy of a big file", unless named), green on `main`:

- moved; copied, then removed ("keeps on the disk a big file"); rotated; copied, then emptied;
- moved with its directory, a link at the old name; moved, a directory at the old name;
- moved, and the new name written again, or moved on, by the next refused batch;
- moved out of a directory that the next refused batch removes; copied, then removed by the next refused batch
  (no path in common);
- refused before the package and gone on with in its batch: its directory moved, then made again; written bigger,
  then rotated;
- a directory that became a link ("saves the files beside a directory that became a link"); a moved directory whose
  files fit one by one and not together: the retry ends ("ends on a moved directory");
- a full disk: not one batch a file ("asks a full disk once for each refused batch").

With no row, in `reference/refused-twin-batch-probes.md` with the outputs of all four rounds:

- a directory moved and made again, a small file written under it by a second refused batch, the copy moved on by a
  third;
- `mkdir -p` names every directory above, so batches that share nothing else share a path;
- a write of the program while the batch goes again must not share a refusal with it, and a program that writes
  without a pause must not keep the retry waiting.

A small write at the old name of a refused move is lost by the store itself, with no twin:
`replica-commit-after-failed-commit.md`, whose question (may a later commit land without the failed one) comes
first.

Dedup: no match in `docs/backlog`, `traps.md` or ADR §Declined concepts (grep `retryReplica`, `refused batch`,
2026-12-31) but the item above, which has the gap and not this retry.

## Challenge

challenge: not run — a factual capture (README §Challenge).
