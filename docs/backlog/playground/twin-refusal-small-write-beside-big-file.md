---
area: playground
status: draft
title: A small write refused in one batch with a twin's cache and a big file stays unsaved
created: 2026-12-31
why: the refused batch is written again whole, for its paths may hang together; a small file that would fit by itself waits for its next write, and a reload before that gives the old content
sources: [https://github.com/rifty-labs/rifty/pull/2207, docs/adr/playground/0614-deliver-verified-load-time-twins-through-the-workbench-owner.md]
code: [packages/workbench/src/workers/twin-save.ts, packages/workbench/src/workers/twin-cache-disk.fault.test.ts, packages/vfs/src/opfs-persist-ledger.ts]
---

## Question

Can the store tell which paths of a refused batch hang together (a rename, a copy then a removal, a file
emptied after its copy), so that the others are written again apart?

## Context

A disk near its quota refuses the batch that has a Rollup/esbuild cache, a small `data.db` and a file too big
for the disk. The cache is removed, `data.db` and the big file go again in one batch and are refused again.
Reproduced on the real replica store: `twin-cache-disk.fault.test.ts`, "saves what is written while the batch
is written again, a big file refused with the package; written" (its `together` case); a new empty directory
in that batch is the same. The store's report has every such path; `main` before #2207 lost them too, and so
does a batch without a twin.

Tried in #2207 and taken back: halves, then smallest first with removals last. Each order lost the only copy
of some big file (moved, rotated, copied then emptied, its directory made a link): the rows "keeps the only
copy of a big file" hold that. A copy and a truncation leave no mark of each other in the ledger.

Dedup: no match in `docs/backlog`, `traps.md` or ADR §Declined concepts (grep `retryReplica`, `refused batch`,
2026-12-31); `vfs/replica-commit-after-failed-commit.md` has the wider gap: a later batch lands without a refused one.

## Challenge

challenge: not run — a factual capture (README §Challenge).
