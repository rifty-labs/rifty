---
area: vfs
status: draft
title: "`Worker#terminate()` leaves a torn file when the thread is in a large `writeFileSync`"
created: 2026-12-24
why: Data loss. A file over 1 MiB that a terminated thread was writing keeps its first part only; in Node it is whole or empty
user_story: As a dev whose program stops a `worker_threads` Worker that writes build output, I want each file whole or not written, but today a file can stay cut in the middle
sources: [PR 1240 review 2026-12-24]
code: [packages/runtime-js/src/ipc/fs-handlers.ts]
---

## Context

A thread writes 8 MiB files in a loop with `fs.writeFileSync`; its creator calls `await terminate()` and
reads the last file. Chromium Workbench, 2026-12-24, 12 runs each:

| | whole | empty | torn |
|---|---|---|---|
| Node 24.16.0 | 9 | 3 | 0 |
| main cd4ed49af | 1 | 0 | 11 |
| #1240 | 0 | 0 | 12 |

A write over the 1 MiB ring goes as `fs.writeChunk` calls, the first truncates; the owner detaches the
thread's ring between two of them. A `spawn` child
SIGKILLed in a 4 MB `writeFileSync`: torn in 19 of 20 here, whole in 20 of 20 in Node 24.16.0 (PR 1441 review).

## Question

Can the owner apply the chunks of one write as one change, without a second copy of a large file?
