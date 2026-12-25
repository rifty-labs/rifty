---
area: runtime-js
status: draft
title: "A rename and an unlink advance the file's ctime"
created: 2026-12-24
why: "`fstat` of an open file that was renamed, replaced or unlinked keeps the old `ctime`; a program that compares it to notice the change sees none"
sources: [docs/adr/vfs/0645-an-open-file-in-fssync-is-the-file-not-its-path.md]
code: [packages/vfs/src/memory-backend.ts, packages/vfs/src/opfs-sync.ts, packages/vfs/src/open-file/node.ts]
---

## Context

Found in the review of PR #1223, COI Workbench in Chromium and the memory store against Node 24.16.0 on Linux. Open a file, write
`abc`, `fstat`, wait 30 ms, unlink it (or `rm` its directory, or rename another file over it), `fstat` again: `nlink` 0, size 3
and `mtime` as in Node; `ctime` advanced in Node, unchanged in rifty. Before #1223 the second `fstat` was `ENOENT`. A plain rename
leaves the entry's and its parents' `ctime` too.

## Acceptance

The program above and a plain rename, on the memory store, the template layer and OPFS: `ctimeMs` advances as in Node.
