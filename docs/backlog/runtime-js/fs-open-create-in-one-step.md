---
area: runtime-js
status: draft
title: "`open` looks at the path, creates and takes the file in one step at its owner"
created: 2026-12-24
why: "Another process that renames a file over the path between a guest's create and its open gives the descriptor the new file, and writes by it overwrite that file; one that renames the file away makes `open` with `w` fail with `ENOENT`. Node does neither"
sources: [docs/adr/vfs/0645-an-open-file-in-fssync-is-the-file-not-its-path.md]
code: [packages/runtime-js/src/builtins/fs-fd-sync.ts, packages/runtime-js/src/ipc/fs-fd-handlers.ts, packages/vfs/src/fs-sync.ts]
---

## Context

Found in the review of PR #1223. A guest's `openSync` is several exchanges: `openPreflight` looks at the path (`fs.stat`; with
`x` also `fs.lstat`) and creates a missing file by path (`fs.writeChunk`), then `fs.open` takes what is there. One process alone
cannot see it. An existing file is taken first, then emptied (`w`).

**A new file replaced.** Guest A opens 250 files with `wx+` and keeps the descriptors; guest B waits for each to exist and renames
another file over it; then A writes one byte by each. Replacements A overwrote:

| Node 24.16.0 | main before #1223 | #1223, two guests over the real rings | #1223, COI Workbench |
|---|---|---|---|
| 0 of 250 | 250 of 250 | 130 of 250 | 0 of 80 |

**An existing file gone.** A sibling loops `renameSync('log', 'log.1'); writeFileSync('log', '')`; the other loops
`openSync('log', 'w')`, one byte, close. Loud errors:

| Node 24.16.0 | main before #1223, over the real rings | #1223, over the real rings | #1223, COI Workbench |
|---|---|---|---|
| 0 of 400 | 52 of 250 (30 `ENOENT open`, 22 `ENOENT write`) | 53 of 250 (`ENOENT open`) | 90 of 400 (`ENOENT open`) |

With `unlinkSync` in place of the rename, in the COI Workbench: Node 0 of 300, main 267, #1223 85 to 113.

The in-process `WriteStream` of a host without Node's own stream classes (`fs-streams.ts`) still empties by path, then takes the file.

The owner doing all of it under one `fs.open` would also save the exchanges.

## Acceptance

Both programs, in the COI Workbench and with two guests over the real rings: 0 overwritten with `w`, `w+`, `wx+`, `a+`; 0 errors.
