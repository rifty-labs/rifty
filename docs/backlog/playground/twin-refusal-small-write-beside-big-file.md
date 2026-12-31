---
area: playground
status: draft
title: A file too big for the disk keeps small writes back when a refused twin cache's batch is written again
created: 2026-12-31
why: what the refused batch took along goes again in one batch; a big file in it, or refused beside it, has the small ones refused too, and a reload before their next write gives the old content
sources: [https://github.com/rifty-labs/rifty/pull/2207, https://github.com/rifty-labs/rifty/pull/2079, docs/adr/playground/0614-deliver-verified-load-time-twins-through-the-workbench-owner.md]
code: [packages/workbench/src/workers/twin-save.ts, packages/workbench/src/workers/twin-cache-disk.fault.test.ts, packages/vfs/src/opfs-persist-ledger.ts]
---

## Question

Which paths of refused batches may be written again apart, when the ledger cannot tell which of them hang
together?

## Context

Audit E04, finding 2 (#2079). On `main` and since #2207 alike; every path is in the store's report. A disk that
takes segments up to 1 MB, a 3 MB cache:

1. The cache's batch has a small `data.db`. While it is held, `big` (2 MB) is written; it is refused by itself.
   The cache is removed, then `data.db` and `big` go in one batch: refused. After a reload `data.db` is old.
   The row was "saves a small file of the refused batch past a file too big for the disk written after it"
   (`ce57f45213`, red on `main`).
2. The same with `big` in the cache's own batch, and with a new empty directory for `data.db`.
3. A small write made while the batch goes again waits behind it and can share the next one's refusal.
4. `big` in the batch of the cache's removal: the removed cache's paths stay in the report.

A `big` refused before the package is no such case: it is left out of the first batch.

### What a retry in parts has to live through

#2207 tried three (halves; smallest first, removals last; whole groups of batches that share a path) and took
them back: each lost, on the real store, what one batch keeps. Rows "keeps the only copy of a big file" and
"keeps on the disk a big file" hold the first three points and the fifth, "ends on a moved directory" the sixth. Each has the big file on the disk and no room for its copy:

- moved; copied, then removed; rotated (moved, a small new file at the old name); copied, then emptied;
- moved with its directory, a link or a directory made at the old name;
- moved, and the new name written again, moved on, or the old directory removed by the next refused batch;
- its directory moved and made again, a small file written under it by a second refused batch, the copy moved on
  by a third;
- copied in the cache's batch, removed by the next refused batch: the two have no path in common;
- a directory of files that fit one by one and not together: the retry must end;
- `mkdir -p` names every directory above, so batches that share nothing else share a path;
- a program that writes without a pause: a retry that waits for its turn alone may wait for ever.

Dedup: no match in `docs/backlog`, `traps.md` or ADR §Declined concepts (grep `retryReplica`, `refused batch`,
2026-12-31); `vfs/replica-commit-after-failed-commit.md` has the wider gap: a later batch lands without a
refused one.

## Challenge

challenge: not run — a factual capture (README §Challenge).
