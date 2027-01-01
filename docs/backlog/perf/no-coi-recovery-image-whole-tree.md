---
area: perf
status: draft
title: The no-COI memory recovery image is the whole VFS on every hand-over, not what changed
created: 2027-01-01
why: A project command's result and (since B16) a self-ended startBin's end frame each carry every file of the VFS, so their cost grows with the tree, not with what the program changed
sources: [ADR-0377, ADR-0596, ADR-0601]
code: [packages/workbench/src/workers/no-coi-recovery-tree.ts, packages/workbench/src/workers/no-coi-owner-core.ts, packages/runtime-js/src/host.ts]
---

## Context

`activationSnapshot` → `readRecoveryTree` walks `/` and puts every file's
bytes into the message. That message is a project command's result (on every
command whose persistence did not fail), a retiring runBin's, and since B16
the end frame of a startBin server that ended by itself in memory storage.
The page replaces its image with each one.

Measured, Chromium, ephemeral, B16 head vs 9240e6397c. Files of 100 B under
`/app/tree`; a server changes 1 or all of them, then `process.exit(0)`.
"Exit +ms" is the response-to-`exit`-event time, head minus main, median of 3:

| Tree | Image (data + metadata) | Changed 1 | Changed all |
|---|---|---|---|
| 100 files | 10.7 KB + 9.7 KB | +0 ms | +0 ms |
| 1 000 | 100.7 KB + 90.7 KB | +8 ms | +7 ms |
| 10 000 | 1.00 MB + 0.92 MB | +65 ms | +80 ms |

The command result on the same tree carries the same image (same sizes).
Heavy tree, 2 000 files × 50 KB (100.0 MB), 2 runs each: the exit is
+146 / +170 ms. A project command changing 1 file, whose result carries the
same 100.0 MB image, takes 262–458 ms on main. The JS heap peak (CDP
`Runtime.getHeapUsage`) does not show the image's ArrayBuffer bytes, so the
peak is not measured.

## Question

Should the page's image be updated by what changed since the last hand-over
(a delta), and what would mark a change in the Worker's store (the replica
log's own records, ADR-0596, or a new journal)? A delta adds a coordination
mechanism: `fault-classes.md` §Class-kill inventory first.
