---
area: perf
status: draft
title: An OPFS replica commit hashes each byte twice, saves unchanged files again and walks the whole store
created: 2026-12-29
why: on a large install into persisted storage the owner spent 294 s of 473 saving; with the walks per delete and per rename gone (PR #2123), hashing, copies and encoding are what is left, and each grows with bytes that did not change or with the size of the project
sources: [docs/adr/vfs/0425-persist-workbench-trees-as-validated-opfs-segments.md, docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/backlog/vfs/opfs-persist-by-range.md]
code: [packages/vfs/src/opfs-replica-codec.ts, packages/vfs/src/opfs-replica-store.ts, packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-drain-scheduler.ts]
---

## Context

Seen while making a delete and a rename cost what they touch (PR #2123); none of it changed there. Lines at the head of PR #2123.

| What | Where | Costs |
|---|---|---|
| Each content byte is hashed twice per commit: as the file, then in the segment | `encodeSegment`, `opfs-replica-codec.ts:176`, `:213` | 2 × the batch's bytes |
| And twice on each load: the segment, then each file in it | `decodeSegment`, `:240`, `:294` | 2 × the bytes of every listed segment, dead ones included |
| The encoder parses back the JSON it has just written, for the digest it had | `:219` | one parse per record |
| Files whose bytes did not change are copied and hashed again: all below a renamed directory, all of the tree in a whole-tree commit, the one file of a `chmod` or `utimes` | `replicaImage`, `opfs-sync.ts:633`, from `captureReplicaRecords` and `persistReplicaBatch` | the files' bytes: one copy, one more into the segment, two hashes |
| Each commit copies the entry map | `ReplicaEntries.next`, `opfs-replica-codec.ts:341` | O(store) |
| Each commit sums the live bytes over all entries | `opfs-replica-store.ts:286` | O(store) |
| Each `rm` and `rename` walks the paths gathered for the next batch | `OpfsDrainScheduler.enqueue`, the loop over `gatherBytes` | O(gathered paths) per call, so quadratic in a batch of many |

Range writes saved as whole files are `vfs/opfs-persist-by-range`.

`#trackedSubtree` in `packages/workbench/src/workers/owner-vfs-authority.ts` walks all entries per directory removed or renamed: another team's.

## Evidence

- CPU profile, 2026-12-29, one run, Workbench in Chromium with COI, persisted storage, machine loaded (21–55 on 32 cores),
  code before PR #2123: `pnpm` 11.28 install of Excalidraw (it ended with exit code 1), owner thread, 294 s of 473 in saving: digests 89,
  `applyReplicaRecords` 84 (the walk per delete, gone with #2123), capture and commit 42 (26 of them whole-tree images),
  encoding 40, the native write 39. Shares hold better than seconds.
  `~/rifty-manager/evidence/install-profile-2026-12-29/REPORT.md`.
- Bytes, one `npm install` with vite, same day, a prototype of the encoder (`807421ba57`, segments as on main):
  24 commits wrote 335 560 510 B of segments (320 MiB) holding 334 998 335 B of files, for a tree of about 47 MiB (two
  whole-tree images, 98 437 743 B together). Hashed: files + segments, 639 MiB by that sum, not counted by itself.
  `~/rifty-npm-pnpm-research/speed-2026-12-29-attribution/proto-1a-codec/required/instrumented/owner-stats/npm_vite.json`.

Both folders are on the work server, not in the repository.

## Question

Which of these may go without a change of the stored format, and which need one (a segment certified by its files' digests, a record
that names bytes already stored)? An ordinary small install spends little here: which user-visible time is the target?
