---
area: vfs
status: draft
title: OPFS persists a range write as the whole file
created: 2026-12-09
why: After unit 4c an fd write costs its bytes over RPC and in Memory, but an OPFS store still copies the whole file — per op in the `files` layout (content cache and write-through), per commit in `replica`
sources: [docs/adr/vfs/0576-fssync-positional-read-and-write-by-range.md]
code: [packages/vfs/src/opfs-sync.ts]
---

## Context

Found while delivering unit 4c (`runtime-js/fs-fd-write-by-range`, branch `t3/fs-fd-filehandle`), recorded in
the ADR-0576 correction 2026-12-09. `OpfsFsSync.writeFileRangeSync` (`opfs-sync.ts`):

- `files` layout (`boot.ts` without storage options): the bytes handed to the write-through task are never
  written in place, so each call copies the whole file into a new buffer (`roomOf` is kept for `replica` only),
  then `stampContent` → `enqueueWriteThrough(path, wholeFile)` — one whole-file `surface.writeFile` per call,
  not merged per path by the scheduler: O(file) twice per write;
- `replica` layout (`boot.ts` with storage options; Workbench `workbench-owner-storage.ts`): the cache grows in
  place; `persistReplicaBatch` → `replicaImage` copies each touched file whole once per commit; writes issued
  while a commit is in flight share the next one; a compaction commit writes a base image of every indexed
  file. A write loop costs O(file × commits) plus compactions.

`replica` speed follow-up after SQLite file support. Chromium 148.0.7778.96, 7fc96c152,
sql.js 1.14.1 guest VFS probe, 1,064,960-byte DB, BEGIN / one-row UPDATE / COMMIT,
DELETE journal, synchronous=NORMAL. 26 owner calls, 10 writes ≤4 KiB. Median of 12 after
3 warmups, unchanged replica → experimental byte-range records in the same log:

- Workbench SAB 45.7 → 23.6 ms, mean stream bytes/commit 2,147,112 → 120,048.
- No-COI SW child 103.3 → 82.9 ms, 2,173,530 → 130,656 bytes.

Includes HEAD and occasional base compaction, excludes UI publication. Local evidence
`~/rifty-npm-pnpm-research/sqlite-real-file/` (`method.md`, `metrics.txt`, `ranges.cjs`).
Whole-image digests mean a codec change. The probe used fresh profiles only.

## Question

Should each layout persist a range write as its range, and by what carrier (the current
`files` surface writes through `createWritable`, and a sync access handle exists only in dedicated workers)?
With it: crash/reload consistency rows, and whether the commit cost matters next to the publication cost
(`perf/workbench-guest-write-cost-grows-with-project`).
