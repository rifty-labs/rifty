---
area: runtime-js
status: draft
title: "`open` that creates a file takes it in the same step at its owner"
created: 2026-12-24
why: "Another process that renames a file over the path between a guest's create and its open gives the descriptor the new file, and writes by it overwrite that file; Node's descriptor is the file it made"
sources: [docs/adr/vfs/0645-an-open-file-in-fssync-is-the-file-not-its-path.md]
code: [packages/runtime-js/src/builtins/fs-fd-sync.ts, packages/runtime-js/src/ipc/fs-fd-handlers.ts, packages/vfs/src/fs-sync.ts]
---

## Context

Found in the review of PR #1223. `openSync(path, 'w')` of a missing file in a guest is two exchanges: `openPreflight` creates it by path (`fs.writeChunk`),
then `fs.open` takes what is at the path. One process alone cannot see it. An existing file is taken first, then emptied.

Guest A opens 250 files with `wx+` and keeps the descriptors; guest B waits for each to exist and renames another file over it;
then A writes one byte by each. Replacements A overwrote:

| Node 24.16.0 | main before #1223 | #1223, two guests over the real rings | #1223, COI Workbench |
|---|---|---|---|
| 0 of 250 | 250 of 250 | 130 of 250 | 0 of 80 |

The owner doing both under one `fs.open` would also save the exchange.

## Acceptance

The program above, in the COI Workbench and with two guests over the real rings: 0 overwritten, with `w`, `w+`, `wx+`, `a+`.
