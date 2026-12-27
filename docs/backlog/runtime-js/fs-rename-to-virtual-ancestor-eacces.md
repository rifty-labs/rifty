---
area: runtime-js
status: draft
title: "`fs.rename` from a guest mount to a name above every mount answers `EACCES`, Linux `EXDEV`"
created: 2026-12-27
why: Linux checks the mount before the parent's permission; a program reading `EXDEV` as "copy instead" gets `EACCES` here
sources: [docs/adr/vfs/0596-symbolic-links-and-permission-bits-in-the-vfs.md, tools/node-parity-runner/cases/fs/hard-link-cross-mount.test.ts]
code: [packages/workbench/src/workers/project-terminal-namespace.ts]
---

## Context

Measured 2026-12-27, Node 24.16.0 on Linux, one-off probe: `fs.renameSync` of a file, and of a
directory, in `/dev/shm` to a free name under `/` (another filesystem, its directory not
writable) → `EXDEV` (syscall `rename`), 31 runs alike. Workbench: a name under a virtual
ancestor with no covering mount (`/x`) — `renameSync` asks `writable()` first, which throws
`EACCES` (`project-terminal-namespace.ts`, `writable`), before `assertOneMount`. `link` to the
same name answers `EXDEV` since PR #1744 (row `["<B>/f","/rifty-link-new"]` of
`hard-link-cross-mount.test.ts`). Predates #1744; left unchanged there by its manager's decision.
Same order, a twin: PR #1744 round-3 review, Node 24.16.0, read-only `/snap/core24/1643` — `renameSync`
of its entry to a temp dir and of a temp file onto it → `EXDEV`; Workbench, a twin on either side →
`EROFS` (`resolve(…, write)` before `assertOneMount`).

## Question

Does `rename` reach the mount rule before the virtual ancestor's `EACCES` for every target
`writable()` refuses (`EISDIR` on a virtual dir, `ENOENT` of a missing parent; both unmeasured), and
before a twin's `EROFS` on either side, as Linux orders them? Parity rows for each, RED, then the order.

## Challenge

challenge: 2026-12-27 — finding capture; no premise critic (README §Challenge)
