---
area: perf
status: draft
title: Without isolation a child process that watches a tree is busy 3 ms a file after every write
created: 2026-12-27
why: A program in a child process does nothing else while its watcher looks at the tree; 1 200 files hold it for 3.3–4.3 s after each write
sources: [PR #1821, docs/adr/runtime-js/0701-a-poll-of-fs-watch-asks-how-often-the-store-was-written.md, docs/adr/runtime-js/0730-parcel-watcher-gets-rifty-s-own-binding-over-the-poll-of-fs-watch.md]
code: [packages/runtime-js/src/builtins/parcel-watcher/binding.ts, packages/runtime-js/src/builtins/fs-watch.ts, packages/runtime-js/src/ipc/sync-rpc-fs.ts, packages/runtime-js/src/ipc/no-coi-child-transport.ts]
---

## Context

After a write anywhere a poll looks at the whole watched tree (ADR-0701 §5): a `readdir` for each directory, an `lstat`
for each entry. In a child process, and with isolation in the main program too, each is a synchronous request to the owner
of the files.

`@parcel/watcher` 2.6.0, one `subscribe`, then three writes of one file, 2026-12-27, PR #1821 before its second review
round, AMD 9950X under load 17–20, Chromium of Playwright. Blocked: the longest gap between two `setImmediate` callbacks around
the write.

| host | process | files looked at | blocked, ms |
|---|---|---|---|
| no-COI | child | 1 200 | 3 268, 4 319, 3 695 |
| no-COI | child | 200 (`ignore: ['node_modules']`) | 556, 549, 576 |
| no-COI | main program | 20 200 | 39, 44, 21 |
| COI | child | 20 200 | 1 033, 1 014, 1 104 |
| COI | main program | 20 200 | 835, 1 036, 875 |

Not measured: recursive `fs.watch` of the same tree (it reads in the same way), a real dev server, a quiet machine.

## Question

How can a look cost a child less than a request a file? One answer of the owner for the whole tree is an option, the
written paths sent by the owner (ADR-0701, Alternatives) another; neither was tried. Is it worth it with isolation too?
